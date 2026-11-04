import { requireViewer } from "@/lib/auth/session";
import { agents, authorityMatrix, dataSources, roles, runtimeHealth, users } from "@/lib/app/queries";
import { PageHeader, Panel, Section, Status } from "@/components/os/bits";
import { agentName, dateTime, gbp, words } from "@/lib/format";
import { ActionForm, Submit } from "@/components/os/forms";
import { createUser, saveAgent, setAuthority, setRuntime, setSourceMode } from "../actions";
import { Input, NativeSelect, Textarea } from "@/components/ui/input";

export default async function SettingsPage() {
  const v = await requireViewer();
  const [ag, auth, rt, ds, us, rs] = await Promise.all([agents(), authorityMatrix(), runtimeHealth(), dataSources(), users(), roles()]);
  const canAgents = v.permissions.has("configure_agents"), canAuth = v.permissions.has("configure_authority");
  const mode = (agent: string, cat: string) => auth.pols.find((p) => p.agent_key === agent && p.category === cat)?.mode;
  return (
    <>
      <PageHeader title="Settings" subtitle="Management controls the agents' objectives, authority, budgets, data access and users. Every change is audited. There is no vendor or Omni account in this instance." />

      <Section title="Agents and objectives">
        <div className="grid md:grid-cols-2 gap-3">
          {ag.map((a) => (
            <Panel key={a.key} className="p-4">
              <div className="flex justify-between"><span className="font-medium">{a.name}</span><Status value={a.enabled ? "active" : "dismissed"} label={a.enabled ? "on" : "off"} /></div>
              <p className="text-xs text-muted-foreground mt-1">{a.remit}</p>
              <p className="text-[11px] text-muted-foreground mt-1">Data domains: {a.data_domains.join(", ")} · tools: {a.tools.join(", ")}</p>
              {canAgents ? (
                <ActionForm action={saveAgent} success="Agent updated">
                  <div className="mt-3 space-y-2">
                    <input type="hidden" name="key" value={a.key} />
                    <Textarea name="objectives" defaultValue={a.objectives.join("\n")} rows={3} aria-label={`${a.name} objectives (one per line)`} />
                    <div className="flex flex-wrap gap-2 items-center">
                      <label className="text-xs text-muted-foreground">Daily model budget £ <Input name="budget" type="number" min={0} step="1" defaultValue={a.daily_budget_pence / 100} className="w-24 inline-block h-7" /></label>
                      {a.kind !== "principal" ? <NativeSelect name="enabled" defaultValue={String(a.enabled)} className="h-7 w-24 text-xs" aria-label="Enabled"><option value="true">On</option><option value="false">Off</option></NativeSelect> : null}
                      <Submit>Save</Submit>
                    </div>
                  </div>
                </ActionForm>
              ) : <ul className="mt-2 text-sm list-disc pl-4">{a.objectives.map((o) => <li key={o}>{o}</li>)}</ul>}
            </Panel>
          ))}
        </div>
      </Section>

      <Section title="Delegated authority">
        <Panel className="overflow-x-auto">
          <p className="text-xs text-muted-foreground px-4 pt-3">Default for all agents, then per-agent overrides. Effective authority is the most restrictive of every agent involved in a request, so delegating to another agent never widens it. Ceilings are fixed: Level 5 is never automatic.</p>
          <table className="w-full text-sm mt-2">
            <thead className="text-xs text-muted-foreground"><tr className="border-b"><th className="text-left p-3">Category</th><th className="p-3">Level</th><th className="p-3">Ceiling</th><th className="p-3 text-left">All agents</th><th className="p-3 text-left">Overrides</th></tr></thead>
            <tbody>{auth.cats.map((c) => (
              <tr key={c.key} className="border-b last:border-0 align-top">
                <td className="p-3"><div>{c.name}</div><div className="text-[11px] text-muted-foreground">{c.description} Decided by {c.approver_roles.map(words).join(", ")}.</div></td>
                <td className="p-3 text-center">{c.level}</td><td className="p-3 text-center text-xs">{c.max_mode}</td>
                <td className="p-3">{canAuth ? (
                  <ActionForm action={setAuthority} success="Authority updated">
                    <div className="flex gap-1"><input type="hidden" name="agent" value="*" /><input type="hidden" name="category" value={c.key} />
                      <NativeSelect name="mode" defaultValue={mode("*", c.key) ?? "off"} className="h-7 w-28 text-xs" aria-label={`${c.name} default`}>
                        {["off", "approval", "auto"].filter((m) => ["off", "approval", "auto"].indexOf(m) <= ["off", "approval", "auto"].indexOf(c.max_mode)).map((m) => <option key={m} value={m}>{m}</option>)}
                      </NativeSelect><Submit>Set</Submit></div>
                  </ActionForm>) : <span className="text-xs">{mode("*", c.key) ?? "off"}</span>}</td>
                <td className="p-3 text-xs">{auth.pols.filter((p) => p.category === c.key && p.agent_key !== "*").map((p) => `${agentName(p.agent_key)}: ${p.mode}`).join(" · ") || "—"}</td>
              </tr>
            ))}</tbody>
          </table>
        </Panel>
      </Section>

      <div className="grid lg:grid-cols-2 gap-6">
        <Section title="Runtime and cost controls">
          <Panel className="p-4 text-sm space-y-2">
            <div>Reasoner: <b>{rt?.reasoner}</b> ({rt?.default_model}). Production uses the company&apos;s own Anthropic API key, set on the runtime host.</div>
            <div>Spend today {gbp(Math.round((rt?.spend_today ?? 0) / 10_000))} · this month {gbp(Math.round((rt?.spend_month ?? 0) / 10_000))}</div>
            {canAgents ? (
              <ActionForm action={setRuntime} success="Runtime updated">
                <div className="flex flex-wrap gap-2 items-center">
                  <label className="text-xs">Daily £ <Input name="daily" type="number" min={0} defaultValue={(rt?.daily_budget_pence ?? 0) / 100} className="w-24 inline-block h-7" /></label>
                  <label className="text-xs">Monthly £ <Input name="monthly" type="number" min={0} defaultValue={(rt?.monthly_budget_pence ?? 0) / 100} className="w-28 inline-block h-7" /></label>
                  <NativeSelect name="paused" defaultValue={String(rt?.paused)} className="h-7 w-32 text-xs" aria-label="Runtime"><option value="false">Running</option><option value="true">Paused</option></NativeSelect>
                  <Submit>Save</Submit>
                </div>
              </ActionForm>
            ) : null}
          </Panel>
        </Section>
        <Section title="Data sources">
          <Panel>{ds.map((s) => (
            <div key={s.key} className="px-4 py-2.5 border-b last:border-0 text-sm flex flex-wrap items-center gap-2">
              <span className="flex-1 min-w-48">{s.name}<span className="block text-[11px] text-muted-foreground">{s.provider} · {s.domains.join(", ")} · last sync {dateTime(s.last_sync_at)}{s.write_approved_by ? ` · write approved by ${s.write_approved_by}` : ""}</span></span>
              <Status value={s.mode === "live_write" ? "at_risk" : s.mode === "read_only" ? "on_track" : "not_reported"} label={words(s.mode)} />
              {v.permissions.has("manage_integrations") ? (
                <ActionForm action={setSourceMode} success="Data source updated">
                  <input type="hidden" name="key" value={s.key} />
                  <NativeSelect name="mode" defaultValue={s.mode} className="h-7 w-32 text-xs" aria-label={`${s.name} mode`}><option value="disabled">Disabled</option><option value="simulated">Simulated</option><option value="read_only">Read only</option><option value="live_write">Live write</option></NativeSelect>
                  <Submit>Set</Submit>
                </ActionForm>
              ) : null}
            </div>
          ))}</Panel>
        </Section>
      </div>

      <Section title="Users">
        <Panel>
          {us.map((u) => <div key={u.id} className="px-4 py-2 border-b text-sm flex justify-between"><span>{u.name} <span className="text-xs text-muted-foreground">{u.email}</span></span><span className="text-xs capitalize">{words(u.role)} · last sign-in {dateTime(u.last_login_at)}</span></div>)}
          {v.permissions.has("manage_users") ? (
            <div className="p-4">
              <ActionForm action={createUser} success="User created" resetOnSuccess>
                <div className="flex flex-wrap gap-2">
                  <Input name="name" placeholder="Name" required className="w-44" aria-label="Name" /><Input name="email" type="email" placeholder="Email" required className="w-56" aria-label="Email" />
                  <NativeSelect name="role" className="w-36" aria-label="Role">{rs.map((r) => <option key={r.key} value={r.key}>{r.name}</option>)}</NativeSelect>
                  <Input name="password" type="password" placeholder="Initial password (12+ chars)" minLength={12} required className="w-56" aria-label="Initial password" />
                  <Submit variant="brand">Add user</Submit>
                </div>
              </ActionForm>
            </div>
          ) : null}
        </Panel>
      </Section>
    </>
  );
}
