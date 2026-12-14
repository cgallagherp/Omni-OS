import type { Metadata } from "next";
import { getCompanyContext } from "@/lib/auth";
import { dataSourceViews, type DataSourceView } from "@/lib/app/data-sources";
import { formatDate, formatDateTime } from "@/lib/domain/format";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ApproveReadOnlyButtons, Ga4SettingsForm, LiveSourceButtons, RequestReadOnlyButton } from "@/components/settings/data-source-forms";

export const metadata: Metadata = { title: "Data sources" };

const words = (s: string) => s.replace(/_/g, " ");

function ModeBadge({ mode }: { mode: string }) {
  if (mode === "simulated") return <Badge variant="risk">simulated data</Badge>;
  if (mode === "read_only") return <Badge variant="on">live · read only</Badge>;
  if (mode === "live_write") return <Badge variant="off">live · write</Badge>;
  return <Badge variant="none">disabled</Badge>;
}

function Credential({ s }: { s: DataSourceView }) {
  if (!s.needs_credential) return null;
  return s.credential_added_at ? (
    <p className="text-[13px]" data-testid={`credential-${s.key}`}>
      Credential stored{s.credential_label ? <>, service account <span className="font-medium">{s.credential_label}</span></> : null}, added on {formatDate(s.credential_added_at, { year: true })}
      {s.credential_added_by ? ` by ${s.credential_added_by}` : ""}.
    </p>
  ) : (
    <p className="text-[13px] text-muted-foreground">No credential stored.</p>
  );
}

function Approval({ s, canManage }: { s: DataSourceView; canManage: boolean }) {
  if (s.mode === "live_write") return <p className="text-xs text-muted-foreground">Live write approved by {s.write_approved_by} on {formatDateTime(s.write_approved_at)}.</p>;
  if (s.mode === "read_only") {
    return (
      <div className="space-y-2">
        <p className="text-xs text-muted-foreground">
          {s.read_approved_by ? `Live read-only access approved by ${s.read_approved_by} on ${formatDateTime(s.read_approved_at)}.` : "Marked read only, but no approval is recorded: connectors will not run until it is approved here."}
        </p>
        <LiveSourceButtons sourceKey={s.key} canTest={s.key === "ga4"} canManage={canManage} />
      </div>
    );
  }
  if (!s.has_connector) return <p className="text-xs text-muted-foreground">No live connector in this build; this source stays simulated.</p>;
  const missingCredential = s.needs_credential && !s.credential_added_at;
  return (
    <div className="space-y-2 rounded-md border border-dashed px-3 py-2.5">
      <p className="text-[13px] font-medium">Live read-only access requires explicit approval</p>
      {s.read_requested_at ? (
        <>
          <p className="text-xs text-muted-foreground">Requested by {s.read_requested_by} on {formatDateTime(s.read_requested_at)}.</p>
          <ApproveReadOnlyButtons sourceKey={s.key} name={s.name} canConfirm={canManage} />
        </>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">
            Saving a credential does not switch the source on. Request the switch; a person who manages integrations then confirms it, and the approval is recorded.
            {missingCredential ? " Store a credential first." : ""}
          </p>
          <RequestReadOnlyButton sourceKey={s.key} disabled={missingCredential} />
        </>
      )}
    </div>
  );
}

export default async function DataSourcesPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await getCompanyContext(slug);
  const canManage = ctx.viewer.permissions.has("manage_integrations");
  const sources = await dataSourceViews();

  return (
    <div className="max-w-5xl space-y-5" data-testid="data-sources">
      <p className="text-[13px] text-muted-foreground">
        External systems are read only or simulated until management approves live access. Connectors never hold write permissions; governed data is written only by the connector role. Credentials are encrypted and never shown again after they are saved.
        {canManage ? "" : " Only people who manage integrations can change these."}
      </p>
      {sources.map((s) => (
        <Card key={s.key} data-testid={`source-${s.key}`}>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              {s.name} <ModeBadge mode={s.mode} />
            </CardTitle>
            <span className="text-xs text-muted-foreground">{s.provider}</span>
          </CardHeader>
          <CardContent className="space-y-3">
            <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-[13px] sm:grid-cols-4">
              <div>
                <dt className="text-[11px] text-muted-foreground">Domains</dt>
                <dd>{s.domains.map(words).join(", ") || "—"}</dd>
              </div>
              <div>
                <dt className="text-[11px] text-muted-foreground">Mode</dt>
                <dd>{words(s.mode)}</dd>
              </div>
              <div>
                <dt className="text-[11px] text-muted-foreground">Status</dt>
                <dd>{words(s.status)}</dd>
              </div>
              <div>
                <dt className="text-[11px] text-muted-foreground">Last sync</dt>
                <dd>
                  {s.last_sync_at ? formatDateTime(s.last_sync_at) : "never"}
                  {s.last_run_status && (
                    <span className="block text-[11px] text-muted-foreground">
                      last run {s.last_run_status}
                      {s.last_run_rows != null ? ` · ${s.last_run_rows.toLocaleString("en-GB")} rows` : ""}
                      {s.last_run_synthetic ? " · simulated" : ""}
                    </span>
                  )}
                </dd>
              </div>
            </dl>
            {s.last_error && <p className="text-xs text-off-ink">Last error: {s.last_error}</p>}
            <Credential s={s} />
            {s.key === "ga4" && canManage && (
              <Ga4SettingsForm propertyId={(s.config.propertyId as string | null | undefined) ?? null} hasCredential={!!s.credential_added_at} />
            )}
            {s.key === "ga4" && !canManage && s.config.propertyId ? <p className="text-[13px]">Property {String(s.config.propertyId)}</p> : null}
            {s.key === "telephony" && (
              <p className="text-xs text-muted-foreground">
                Calls and transcripts are imported from the telephony system&apos;s export (<code>npm run import:calls</code>). Transcripts are redacted before they are stored, and advisor identities are never stored.
              </p>
            )}
            <Approval s={s} canManage={canManage} />
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
