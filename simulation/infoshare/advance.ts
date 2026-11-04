// SIMULATED passage of time. Loads the next month of governed data, and the simulated "world"
// responds to what people actually did with the agents' tasks: where a recovery plan was
// completed, usage recovers; where duplicated environments were decommissioned, hosting falls;
// where nothing was done, the trend continues. This lets the acceptance scenarios exercise
// Verify and Learn honestly — outcomes depend on recorded activity, never on the agents'
// own claims. Loaded through the os_sync role like any connector.
import type pg from "pg";
import { addMonths } from "../../src/lib/metrics/revenue";

async function doneTask(db: pg.ClientBase, pattern: string) {
  const r = await db.query("select count(*)::int n from actions where status = 'done' and title ilike $1", [pattern]);
  return r.rows[0].n > 0;
}

export async function advanceMonth(sync: pg.ClientBase, owner: pg.ClientBase, month: string) {
  const prev = addMonths(month, -1);
  const { rows: last } = await sync.query("select customer_id, product_key, arr_pence from arr_monthly where month = $1", [prev]);
  if (!last.length) throw new Error(`no ARR for ${prev}`);
  const { rows: custs } = await sync.query("select id, segment from customers");
  const seg = new Map(custs.map((c) => [c.id, c.segment]));

  // Revenue: without renewal-loss work, the next policing renewal also cuts scope.
  const interviewed = await doneTask(owner, "Renewal-loss review%");
  const police = last.filter((r) => seg.get(r.customer_id) === "policing" && r.product_key === "policing_share").sort((a, b) => b.arr_pence - a.arr_pence);
  const cutNext = interviewed ? null : police[5]?.customer_id;
  for (const r of last) {
    let v = r.arr_pence;
    if (cutNext && r.customer_id === cutNext && r.product_key === "policing_share") v = Math.round(v * 0.6 / 100) * 100;
    await sync.query("insert into arr_monthly(month, customer_id, product_key, arr_pence) values ($1,$2,$3,$4) on conflict do nothing", [month, r.customer_id, r.product_key, v]);
  }

  // Retention: usage and tickets respond to completed account recovery plans.
  const { rows: usage } = await sync.query("select customer_id, product_key, licensed_users, active_users, sessions from usage_monthly where month = $1", [prev]);
  const { rows: plans } = await owner.query("select title from actions where status = 'done' and title ilike 'Account recovery plan:%'");
  const { rows: names } = await sync.query("select id, name from customers");
  const recovered = new Set(names.filter((c) => plans.some((p) => p.title.includes(c.name))).map((c) => c.id));
  const { rows: base } = await sync.query("select customer_id, product_key, avg(active_users)::int a from usage_monthly where month between $1 and $2 group by 1,2", [addMonths(prev, -5), addMonths(prev, -3)]);
  const baseOf = new Map(base.map((b) => [`${b.customer_id}|${b.product_key}`, b.a]));
  const { rows: risky } = await sync.query("select distinct customer_id from support_tickets where priority in ('p1','p2') and opened_at > $1::date - 90", [month]);
  const riskySet = new Set(risky.map((r) => r.customer_id));
  let tid = (await sync.query("select count(*)::int n from support_tickets")).rows[0].n + 100000;
  for (const u of usage) {
    let active = u.active_users;
    if (recovered.has(u.customer_id)) active = Math.round((baseOf.get(`${u.customer_id}|${u.product_key}`) ?? active) * 0.95);
    await sync.query("insert into usage_monthly(month, customer_id, product_key, licensed_users, active_users, sessions) values ($1,$2,$3,$4,$5,$6) on conflict do nothing",
      [month, u.customer_id, u.product_key, u.licensed_users, active, active * 15]);
  }
  for (const cid of riskySet) {
    if (recovered.has(cid)) continue;
    for (const [d, p] of [["05", "p1"], ["14", "p2"]]) {
      await sync.query("insert into support_tickets(id, customer_id, opened_at, closed_at, priority, category, escalated) values ($1,$2,$3,null,$4,'data_sync_failure',false)",
        [`T${tid++}`, cid, `${month.slice(0, 8)}${d}T09:00:00Z`, p]);
    }
  }

  // Cost: duplicated environments disappear only if someone decommissioned them.
  const { rows: ledger } = await sync.query("select cost_centre, category, supplier, amount_pence, description from cost_ledger where month = $1", [prev]);
  const decommissioned = await doneTask(owner, "Decommission duplicated hosting environments%");
  const drGone = await doneTask(owner, "Approved: Give notice on the second disaster-recovery%");
  const contractorsReviewed = await doneTask(owner, "Review new contractors commitments%");
  for (const l of ledger) {
    if (decommissioned && /fernwood-prod|legacy-asset-staging/.test(l.description ?? "")) continue;
    if (drGone && /acquired-housing-dr/.test(l.description ?? "")) continue;
    if (contractorsReviewed && /billing migration contractors/.test(l.description ?? "")) continue;
    await sync.query("insert into cost_ledger(month, cost_centre, category, supplier, amount_pence, description) values ($1,$2,$3,$4,$5,$6)",
      [month, l.cost_centre, l.category, l.supplier, l.amount_pence, l.description]);
  }
  // Finance: recurring revenue is recognised from this month's billing ARR; services continue at the
  // prior month's level. Budgets already exist for the year.
  const arrNow = (await sync.query("select coalesce(sum(arr_pence),0)::bigint t from arr_monthly where month = $1", [month])).rows[0].t;
  await sync.query("insert into finance_monthly(month, line, scenario, amount_pence) values ($1,'recurring_revenue','actual',$2) on conflict do nothing", [month, Math.round(Number(arrNow) / 12 / 100) * 100]);
  await sync.query(`insert into finance_monthly(month, line, scenario, amount_pence) select $1, line, 'actual', amount_pence from finance_monthly
    where month = $2 and line = 'services_revenue' and scenario = 'actual' on conflict do nothing`, [month, prev]);
  await sync.query("insert into headcount_monthly(month, department, fte, employment_cost_pence, open_roles) select $1, department, fte, employment_cost_pence, open_roles from headcount_monthly where month = $2 on conflict do nothing", [month, prev]);

  // Commercial: re-engaged deals get activity; a cross-sell campaign creates pipeline.
  if (await doneTask(owner, "Re-engage%stale deals%")) await sync.query("update deals set last_activity_at = $1 where not closed and kind <> 'renewal'", [`${month.slice(0, 8)}10T10:00:00Z`]);
  if (await doneTask(owner, "Cross-sell Asset Management%")) {
    const { rows: ws } = await sync.query("select c.id, c.name from customers c where c.segment = 'local_authority' and not exists (select 1 from arr_monthly a where a.customer_id = c.id and a.product_key = 'asset_management') order by c.id limit 8");
    for (const [n, c] of ws.entries()) {
      await sync.query("insert into deals(id, customer_id, name, kind, stage, amount_pence, close_date, last_activity_at, created_at, closed) values ($1,$2,$3,'cross_sell','qualified',$4,$5,$6,$6,false) on conflict do nothing",
        [`DX${month.slice(0, 7)}-${n}`, c.id, `${c.name} — Asset Management`, 9_000_000, addMonths(month, 2), `${month.slice(0, 8)}12T10:00:00Z`]);
    }
  }
  await sync.query("insert into sync_runs(source_key, status, synthetic, finished_at, rows_loaded) values ('finance','done',true,now(),$1)", [last.length]);
}
