-- Governed finance data: recognised revenue by month (actual and budget), as the finance system
-- reports it. Written only by connectors (os_sync); read by people and agents. EBITDA is computed
-- from this plus the cost ledger / budgets (src/lib/metrics/finance.ts).
set search_path = os, public;

create table finance_monthly (
  month        date not null,
  line         text not null check (line in ('recurring_revenue','services_revenue')),
  scenario     text not null check (scenario in ('actual','budget')),
  amount_pence bigint not null,
  primary key (month, line, scenario)
);
grant select on finance_monthly to os_app, os_agent;
grant select, insert, update, delete on finance_monthly to os_sync;
create trigger signal_finance_monthly after insert or update or delete on finance_monthly
  for each statement execute function signal_stmt();
