# Connectors

Connectors load **governed data** (the tables agents and reports read) from the company's own systems. They are read-only, run as the `os_sync` database role, and run only for a data source that management has approved for live read-only access. Until then every source is simulated, flagged `synthetic` and labelled in the interface.

| Source | Code | Writes | How it runs |
|---|---|---|---|
| Google Analytics 4 (`ga4`) | `src/lib/connectors/ga4.ts` | `web_analytics_daily` | `npm run sync`, or the runtime worker every `OS_SYNC_MINUTES` |
| Call recordings and transcripts (`telephony`) | `src/lib/connectors/calls-import.ts` | `calls`, `call_transcripts` | `npm run import:calls -- <export.csv \| export.json>` |

Shared pieces: `crypto.ts` (credential encryption), `google-auth.ts` (service-account JWT), `http.ts` (injectable HTTP), `sources.ts` (approval check, `sync_runs`, status), `redact.ts`, `index.ts` (registry and runner). Settings → Data sources is `src/app/(app)/c/[slug]/settings/data-sources`, with operations in `src/lib/app/data-sources.ts` and actions in `src/lib/actions/data-sources.ts`.

## The rules

* **Never write permissions.** GA4 is read with the `analytics.readonly` scope only; the code refuses any other scope, and the service account needs only the Viewer role.
* **Approval before live data.** A connector refuses to run unless the source's mode is `read_only` *and* an approval is recorded (`read_approved_by`, `read_approved_at`). In `simulated` or `disabled` mode it does nothing. A source in `live_write` mode is refused as well; a connector never runs with write access.
* **Configuration can't grant access.** A trigger (`008_connectors.sql`) clears any approval on insert, refuses the switch to `read_only` unless a signed-in person with `manage_integrations` makes it, stamps their name and the time, and ignores direct writes to the approval columns. Returning a source to simulated or disabled clears the approval and any pending request.
* **Credentials are encrypted.** Stored in `source_secrets` as AES-256-GCM (`v1:` + base64 of IV, tag and ciphertext), with a 256-bit key derived by HKDF-SHA256 from `OS_ENCRYPTION_KEY`, and the source key as authenticated data, so a ciphertext copied onto another source won't decrypt. The web role (`os_app`) can write a secret but can read only its label (the service-account email), who added it and when. Only `os_sync` can read the ciphertext. Secrets are never logged, put in errors, written to the audit log or sent to the browser.
* **People data stays aggregated.** GA4 is read as aggregates by day, channel, source/medium, campaign, landing page and (optionally) region. No user, client or session ids are read. Landing pages lose their query string and fragment, which can carry click ids or form values. Calls are attributed to a team, never an advisor (see below).

## Google Analytics 4

### Create the service account (company's Google Cloud project)

1. In Google Cloud console → *IAM & Admin → Service accounts*, create a service account such as `omni-os-ga4-reader`. Give it **no** project roles.
2. In *APIs & Services → Library*, enable the **Google Analytics Data API** for the project.
3. On the service account, go to *Keys → Add key → Create new key → JSON*. This downloads the key file. Treat it as a password.
4. In GA4 → *Admin → Property access management*, add the service account's email (`…@….iam.gserviceaccount.com`) with the **Viewer** role, on that property only.
5. In GA4 → *Admin → Events*, check that the enquiry event and the call event in the company configuration (`revenueEngine.ga4.enquiryEvent` / `callEvent`, e.g. `generate_lead` and `click_to_call`) are marked as **key events**. If they are not, the connector falls back to counting the raw events (see below).
6. Note the numeric **property id** (*Admin → Property details*). It is not the `G-…` measurement id.

### Store it in Omni OS

Settings → Data sources → Google Analytics 4. Enter the property id, and either upload the JSON key or paste it, then Save. The server validates the key (it must be a `service_account` key whose private key loads), keeps only `type`, `project_id`, `private_key_id`, `private_key` and `client_email`, encrypts it and stores it. The page then shows only "Credential stored, service account *x*, added on *date* by *person*". Saving again replaces the credential.

`OS_ENCRYPTION_KEY` (at least 32 characters, e.g. `openssl rand -hex 32`) must be set for the web service, the runtime and anything that runs `npm run sync`. If it changes, stored credentials can't be decrypted and must be saved again.

### What is read

`properties/{id}:runReport` on `analyticsdata.googleapis.com/v1beta`:

* dimensions `date`, `sessionDefaultChannelGroup`, `sessionSourceMedium`, `sessionCampaignName`, `landingPage` (or `landingPagePlusQueryString`, which is then stripped), and `region` if `config.includeRegion` is true;
* metrics `sessions`, `engagedSessions`, `keyEvents:<enquiryEvent>`, `keyEvents:<callEvent>`.

With `config.eventMetric` set to `auto` (the default), a 400 response to the `keyEvents:` metrics makes the connector use two reports instead: sessions, plus `eventCount` by `eventName`, filtered to the two events. Set `eventCount` or `keyEvents` in the data source's `config` to force one approach.

* **Paging.** `limit` and `offset` (default page 100,000 rows) until `rowCount` is reached, with at most 50 pages.
* **Quota.** `returnPropertyQuota` is set. The sync stops, and records why, if fewer than 1,000 daily tokens remain.
* **Errors.** 429 and 5xx are retried with exponential back-off (honouring `Retry-After`), up to 4 times. A 403 is reported as "add the service account as a Viewer". Errors go to `sync_runs.error` and `data_sources.last_error` without request bodies or tokens.

### What is stored

GA4 channel groups map to the company's channels through `revenueEngine.channels[].ga4Channels` (case-insensitive). Anything unmapped (Paid Social, Email, Unassigned…) becomes `other`. Rows that collapse onto the same key, such as two GA4 groups mapped to one channel or two query strings on one page, are summed. The window is **replaced** in one transaction: the last **35 days** on each sync (`config.windowDays`), and on the **first** live sync a backfill of 425 days (`config.backfillDays`). The first sync also deletes the simulated (`synthetic`) rows in `web_analytics_daily`, so live and simulated figures are never mixed. Each run is recorded in `sync_runs`, and the source's `status`, `last_sync_at` and `last_error` are updated. The window is read before anything is written, so a failed sync leaves the table unchanged.

### Approve live read-only access

1. Save the property id and the credential. **This does not switch the source on.** The page says "Live read-only access requires explicit approval".
2. Click **Request live read-only access**. The request is recorded with who made it.
3. A person with the `manage_integrations` permission (by default the CEO and administrators) clicks **Confirm live read-only access**. The database switches the source to `read_only` and records their name and the time. The change shows in the configuration history and the audit log.
4. **Test connection** (available only once approved) signs in and reads one small report, 7 rows of sessions by date. It writes nothing.
5. The next `npm run sync`, or the runtime's next sync pass, backfills. To withdraw access, use **Return to simulated**. Data already loaded stays; the approval is cleared.

The mode selector in Agents → Configuration can also switch a source to read only. That path asks for confirmation and is stamped by the same trigger.

### Running

* `npm run sync` runs every approved connector; `npm run sync -- ga4` runs one. Both run as `os_sync` (`SYNC_DATABASE_URL`, or `DATABASE_URL` with `OS_SYNC_PASSWORD`).
* The runtime worker (`npm run runtime`) calls the same runner every `OS_SYNC_MINUTES` (default 360; `0` turns it off). While no source with a connector is approved, it doesn't open the sync connection at all.
* Test connection runs inside the web app as `os_sync`, so the web service needs that role's connection too.
* New rows fire the usual change signal on `web_analytics_daily`, so the Principal re-monitors.

## Call and transcript import

`npm run import:calls -- calls.csv [--dry-run] [--synthetic] [--source telephony] [--speaker "Agent 1=advisor"] [--format csv|json]`

* **Input.** A CSV with a header row, or JSON (an array, or `{"calls": [...]}`). Recognised fields, with common aliases: `call_id`, `enquiry_id`/`lead_id`, `started_at`/`start_time`, `direction` (`inbound`/`outbound`, also `in`/`out`), `call_type`, `team`, `duration` (seconds, `mm:ss` or `hh:mm:ss`), `outcome`/`disposition`, `transcript`. A transcript is either speaker turns (`[{speaker, text}]`) or text with `Advisor:` / `Client:` lines. Agent, rep, customer and caller labels are understood, and timestamps are dropped. Any other speaker label is refused rather than guessed, because it is often a person's name. Map it with `--speaker`.
* **Validation.** Each record is checked with zod. Invalid records are listed with the reason and skipped; the others load. Duplicate ids within a file are rejected.
* **Redaction.** Before storage, every turn has email addresses, phone numbers, UK postcodes, NHS numbers, dates of birth and other full dates, long digit runs, and names introduced as names ("my name is…", "Mrs …") replaced with placeholders such as `[PHONE]`. This is a safety net, not a guarantee: transcription should redact at source too. `call_transcripts.redacted` is set.
* **Advisor identities are not stored.** Any column naming or identifying the person who handled the call (`advisor`, `agent`, `agent_email`, `user_id`, `owner`, `rep`, `handled_by`, `extension`…) is dropped on read and never mapped to a column. The import reports which columns were dropped. Calls are attributed to a team only, and speakers are stored only as the role `advisor` or `client`. Script-adherence findings are therefore about script steps, call types and teams, never named individuals.
* **Loading.** Records load as `os_sync` in one transaction, upserted on call id. Enquiry ids that aren't in `enquiries` are left unlinked and counted, because of the foreign key. A real import needs the `telephony` source approved for live read-only access, through the same request-and-confirm flow; it needs no credential. While the source is simulated, only `--synthetic` imports are accepted, and those rows are flagged `synthetic`. `--dry-run` validates and redacts without writing anything.
