import { requireViewer } from "@/lib/auth/session";
import { company, kpis, northStar } from "@/lib/app/queries";
import { PageHeader, Panel, Section, Status } from "@/components/os/bits";
import { date, kpiValue } from "@/lib/format";

export default async function NorthStarPage() {
  await requireViewer();
  const [ns, c, k] = await Promise.all([northStar(), company(), kpis()]);
  if (!ns) return <PageHeader title="North Star" subtitle="Not configured yet." />;
  return (
    <>
      <PageHeader title="North Star" subtitle={`Version ${ns.version} · updated ${date(ns.updated_at)}`} />
      {c?.reporting.provenance ? <p className="text-xs text-muted-foreground mb-6 max-w-3xl">Source: {c.reporting.provenance}</p> : null}
      <div className="grid md:grid-cols-2 gap-6">
        <Section title="Vision"><Panel className="p-5 text-lg">{ns.vision}</Panel></Section>
        <Section title="Mission"><Panel className="p-5">{ns.mission}</Panel></Section>
      </div>
      <Section title="Values">
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {ns.core_values.map((v) => <Panel key={v.name} className="p-4"><div className="font-medium">{v.name}</div><p className="text-sm text-muted-foreground mt-1">{v.description}</p></Panel>)}
        </div>
      </Section>
      <Section title={`Destination — ${ns.horizon}`}><Panel className="p-5">{ns.destination}</Panel></Section>
      <Section title="Financial objectives">
        <Panel>
          <table className="w-full text-sm">
            <thead className="text-xs text-muted-foreground"><tr className="border-b"><th className="text-left p-3">Objective</th><th className="text-right p-3">Target</th><th className="text-right p-3">By</th><th className="text-right p-3">Now</th><th className="p-3"></th></tr></thead>
            <tbody>
              {ns.financial_objectives.map((o) => {
                const kk = k.find((x) => x.key === o.kpi);
                return <tr key={o.kpi} className="border-b last:border-0"><td className="p-3">{o.label}</td><td className="p-3 text-right">{kk ? kpiValue(kk.unit, kk.unit === "gbp" ? o.target * 100 : o.target) : o.target}</td><td className="p-3 text-right">{date(o.by)}</td><td className="p-3 text-right">{kk ? kpiValue(kk.unit, kk.actual) : "—"}</td><td className="p-3 text-right">{kk ? <Status value={kk.status} /> : null}</td></tr>;
              })}
            </tbody>
          </table>
        </Panel>
      </Section>
      <Section title="Operating model"><Panel className="p-5 text-sm">{ns.operating_model}</Panel></Section>
    </>
  );
}
