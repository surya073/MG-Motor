# MG Lead Exchange — 15-path demo runbook

## Scope used

The concrete Pilot scope is **Happy 1–5 plus Unhappy 1–10 (15 paths)**. The supplied draft also contains Unhappy 11–12, while the enhanced workbook's Read Me refers to proposed Happy 6 / Unhappy 13–14. The implementation retains safe handling for Unhappy 11–12, but this runbook does not silently substitute those proposed paths for the requested 15.

## Synchronisation faults fixed

1. Outbound status was copied raw into the configured target and then translated into a separate hard-coded `status` property. Dealer APIs could receive two contradictory statuses.
2. Inbound mapping left the raw dealer status in the update after a mapping failure, so an unapproved value could reach MG.
3. Echo prevention compared a hash of the mapped outbound payload with a hash of the dealer's entire webhook record. Those shapes can never match, so the loop guard was dead.
4. Webhook dedupe treated the dealer lead ID as an event ID. After the first webhook, later updates for the same lead were discarded.
5. Payload-hash dedupe was unsafe for Zoho notifications: two rapid changes can have identical notification bodies (`ids` plus `affected_fields`). Only a provider event ID is now used for event-level dedupe; business-state fingerprints make no-ID retries idempotent.
6. The OEM webhook returned before lead/dealer synchronisation completed. A serverless runtime could freeze the unfinished work.
7. `fetchDealerMaster()` referenced undefined variables before making the CRM call, breaking dealer synchronisation.
8. Status rows were stored in both directions, but the mapper ignored the `direction` column. Reversed rows and query order could therefore choose a value from the wrong CRM. Direction is now enforced and ambiguous mappings are held.
9. The code queried and wrote MG fields that do not exist (`Customer_Name`, `Dealer_Remarks`, `Assigned_Date`, `Last_Status_Update`). Live metadata confirms names are `First_Name` + mandatory `Last_Name`, and `Lead_Status_Modified_Time`; unsupported writes are now blocked.

## Production configuration checklist

Configure these Catalyst environment variables before deployment:

- `CRON_SECRET`: long random secret sent as `X-Cron-Secret` by every scheduler job.
- `PUBLIC_FUNCTION_BASE_URL`: **required**, this project's own deployed function base URL (`https://<project-domain>/server/mg_motors_au_function`), without a trailing slash. Every Zoho watch channel (OEM and dealer) sends notifications to a URL built from it; there is no built-in fallback, and registration fails before touching Zoho when it is missing or not a plain https URL. Keep it in `catalyst-config.json` too, or a deploy unsets it.
- `OEM_WATCH_RENEW_BEFORE_MINUTES` (default 360, 60-1200) and `OEM_WATCH_EXPIRY_ALERT_MINUTES` (default 120, 15-600): `/cron/fast-recover` renews the OEM watch channel once less than this much of its 23-hour life remains, and raises an Unhappy 11 alert when it is about to lapse (or has) and cannot be renewed. Renewal updates the existing channel in place (Zoho `PATCH /actions/watch`), creates one only when none of this notify URL exists, never deletes before a working channel is confirmed, and never touches channels of another notify URL. `/cron/renew-webhook` still forces a renewal.
- `FUSION_UNSIGNED_WEBHOOK_DEALER_CODES` (comma-separated MG dealer codes, e.g. `411802,406802`, or `*` for every Fusion dealer; currently `*`): Fusion SD dealers whose webhooks are accepted **without a signature** (MG decision, 20 Nov 2026). No secret is checked for them, so anyone who knows the dealer's webhook URL can post for it; a Fusion dealer not covered must still sign. A processed unsigned webhook still proves the return channel for the SLA gate. Keep it in `catalyst-config.json` too, or a deploy unsets it.
- `INBOUND_STALE_EVENT_GUARD` (default on; `false` turns it off): an inbound dealer event older than the last one applied to the same lead is not applied (logged `SKIPPED` / `STALE_EVENT`). Replayed events date the dealer action (First Action / Test Drive / Closed dates, SLA clock) by their own event time.
- Optional Data Store columns (the code works without them; create them to enable the feature):
  - `lead_integrations.last_inbound_event_at` (DateTime): needed by `INBOUND_STALE_EVENT_GUARD`.
  - `webhook_channels.notify_url` (Text), `events` (Text), `owner_project_id` (Text), `owner_environment` (Text), `zoho_org_id` (Text): what Zoho read back for each channel, and who registered it.
- Optional table `lead_activities` (dealer activity log, shown as "Dealer Activity" on the admin lead detail page; the code works without it and the card is hidden). Columns, all Varchar except `description` (Text): `zoho_lead_id` (100, filtered on, so it must not be Text), `integration_id`, `dealer_code`, `crm_type`, `source_event_id` (100), `event_type`, `description`, `user_name` (255), `followup_status`, `event_created_at`, `event_updated_at`, `snapshot_at`, `deleted_at` (40, ISO 8601 strings). Created in Development on 25 Nov 2026 (table id 818000000192624), with every role given SELECT/INSERT/UPDATE/DELETE like `integration_logs`; repeat for Production. Filled from Dealer Studio webhook `lead_events` (calls, SMS, emails, notes) by `services/integrations/leadActivityService.js`; nothing in it is written to MG's CRM. Give the function's role read/write permission on it, like the other tables. Every Dealer Studio post now costs 2 extra ZCQL reads (lead lookup + stored activities) plus a write per new or changed activity.
- `DEALER_STUDIO_ACTIVITY_FOLLOWUP` (default off; `true` in Development since 27 Nov 2026): a Dealer Studio activity (any type: call, SMS, AI SMS, email, note, in person) moves a lead MG still has as Not Contacted / Update Pending to Follow-up 1 on the first activity and Follow-up 2 on the second (two or more at once go straight to Follow-up 2); Follow-up 1 moves to Follow-up 2 on the second. A status the dealer sets (working, lost, invalid, a sale, a completed test drive) wins, and Contacted / Contact in Future / Lost / Dropped / Not Qualified are never changed. Forward only. First_Action_Date is stamped with the first activity's day. Needs `lead_activities`. Rules in `services/integrations/dealerActivityFollowUp.js`. One-off backfill for leads that already had activities: `POST /cron/backfill-activity-follow-ups` (`X-Cron-Secret`; body `{ "dryRun": true }` first, then `{}`; `limit` default 50, re-run until `remaining` is 0).
- AutoPlay dealers (crm_type `AUTOPLAY`): four Varchar(20) columns on `dealer_integrations`: `autoplay_dealer_id`, `autoplay_yard_id`, `autoplay_source_id`, `autoplay_campaign_id` (the dealer's AutoPlay ids, sent with every lead; dealer and campaign are required). Created in Development on 26 Nov 2026; repeat for Production. The OAuth client id and secret AutoPlay issued are saved per dealer on the Dealer CRM page as the encrypted credentials `AUTOPLAY_CLIENT_ID` / `AUTOPLAY_CLIENT_SECRET`. Only Test Drive enquiries are sent (the only AutoPlay campaign so far; others are skipped as `AUTOPLAY_NO_CAMPAIGN`). Optional env var `AUTOPLAY_NEW_LEADS_ONLY` (default on: leads created before the dealer was connected are not sent). AutoPlay's limit (1 request/second, 10/minute, 100/hour per credential) is kept by `services/integrations/autoPlayRateBudget.js` through Catalyst Cache. Return updates from AutoPlay post to `/webhooks/dealers/<dealerCode>` with `X-Webhook-Token` (or an HMAC-SHA256 `X-Signature`): env var `AUTOPLAY_WEBHOOK_SECRET` (64-char hex, shared by every AutoPlay dealer, AUTOPLAY integrations only) is accepted alongside the dealer's own `WEBHOOK_SECRET`. Set it in Production too, and share it with AutoPlay only through a one-time secret link.
- Indiqator / LeadDriver dealers (crm_type `INDIQATOR`, API docs in `data/indiqatorDocs/Indiqator_API_Documentation.pdf`): one Varchar(50) column on `dealer_integrations`, `indiqator_department_id` (the Department ID Indiqator gives per dealer; the adapter reads its `sellerIdentifier` from `GET /api/departments/{id}` and creates every lead there). Created in Development on 15 Dec 2026; repeat for Production. The OAuth client id and secret Indiqator issued are saved per dealer on the Dealer CRM page as the encrypted credentials `INDIQATOR_CLIENT_ID` / `INDIQATOR_CLIENT_SECRET`. "Connect Dealer CRM" gets a token and reads the department back; it sends no lead. Indiqator has no lead-update API, so only creates are sent (updates are logged as skipped), and no MG status is sent. Optional env var `INDIQATOR_NEW_LEADS_ONLY` (default on: leads created before the dealer was connected are not sent). Indiqator's lead-update webhook (`LeadCreated` / `LeadUpdated`) is not connected yet. Optional env var `INDIQATOR_WEBHOOK_SECRET` (64-char hex, shared by every Indiqator dealer, INDIQATOR integrations only) is accepted as `X-Webhook-Token` alongside the dealer's own `WEBHOOK_SECRET`; set it in the Catalyst Console, not in `catalyst-config.json`. Webhook guide for Indiqator: `data/indiqatorDocs/MG_X_Indiqator_Webhook_Guide.pdf`.
- Star Auto dealers (crm_type `STAR_AUTO`, first Melbourne City MG; API summary in `data/melbourneCityMgDocs/Star_Auto_MG_Lead_Exchange_API.pdf`, mapping workbook `MG_X_Star_Auto_Field_Status_Mapping.xlsx` in the same folder): no new columns. The API key Star Auto issued is saved per dealer on the Dealer CRM page as the encrypted `API_KEY` credential (auth type fixed to API key) and sent in `X-API-Key`, with `X-Signature` = Base64 HMAC-SHA256 of the body keyed with the same key (env `STAR_AUTO_SIGN_REQUESTS`, default on; `off` sends the key alone). Base URL: test `https://mgcheckin-staging.contact-feraler.workers.dev`, production `https://portal.starauto.com.au` (the default when blank). Create path `/api/v1/partners/mg-motor/dealers/{dealerCode}/leads` (MG's dealer code is filled in); updates are `PATCH .../leads/{mgLeadId}`, keyed by the MG Enquiry ID, which every payload carries as text. "Connect Dealer CRM" looks up a probe mgLeadId and expects `not_found`; it sends no lead. MG's Enquiry Status / Outcome go on create only. Optional env var `STAR_AUTO_NEW_LEADS_ONLY` (default on). Return updates post to `/webhooks/dealers/<dealerCode>` with the dealer's own `WEBHOOK_SECRET` as `X-Webhook-Token` and/or a Base64 (or hex) HMAC-SHA256 `X-Signature`; status translation is the Star Auto default status map.
- Digital Dealer dealers (crm_type `DIGITAL_DEALER`, Metis CRM; first Tamworth MG, Darwin MG, Townsville MG and Burdekin MG; Lead API v1.0, Metis statuses and the workbook response in `data/digitalDealerDocs/`): no new columns. The API key Digital Dealer issues (by secure link, with the base URL) is saved per dealer on the Dealer CRM page as the encrypted `API_KEY` credential and sent in `X-API-Key`; there is no default base URL (sandbox = their demonstration dealership on the same API). Create `POST /api/v1/leads/ingest` with MG's own Zoho field names, `mgLeadId` (MG Enquiry ID, as text) and `dealerId` (MG's dealer code, from the connection); a resend of the same mgLeadId answers 200 with the original `lead_id`, so retries never duplicate. Updates are `PATCH /api/v1/leads/reference/{mgLeadId}` with only the 13 fields MG may update plus `lastUpdated` (ISO 8601 with the project offset). No MG status or outcome is ever sent (Metis sets New). getLead is unsupported (lookup takes mgLeadId only). "Connect Dealer CRM" looks up a probe mgLeadId and expects 404; it sends no lead, and only proves the base URL and key (whether the dealer code is enabled shows on the first create, as a 404 `INVALID_CRM_CONFIGURATION`). Optional request signing (hex HMAC `X-Signature`) is not sent: no shared secret agreed yet. Optional env var `DIGITAL_DEALER_NEW_LEADS_ONLY` (default on). Return updates post to `/webhooks/dealers/<dealerCode>` with `X-Webhook-Token` (or `X-API-Key`) and/or a Base64 HMAC `X-Signature`, keyed with either the dealer's own `WEBHOOK_SECRET` or the env var `DIGITAL_DEALER_WEBHOOK_SECRET` (one token for every Digital Dealer dealer, the way `INDIQATOR_WEBHOOK_SECRET` works; set it in the Catalyst Console, never in a committed file); stage translation is the Digital Dealer default status map. Not yet done: translating Metis `outcome` values (Sold / Delivered -> Retail Order, Test Drive, Lost) and `lostReason` on the way in; until then do not enable inbound webhooks for these dealers.
- Dealer Studio held updates (23 Dec 2026): an update that cannot be applied at once (e.g. Unhappy 4 `CONCURRENT_UPDATE_IN_PROGRESS`) is kept, encrypted, as a PENDING `webhook_events` row and replayed by `/cron/replay-inbound-events` and `/cron/fast-recover`. A newer applied post that carries the same fields replaces it. On by default; `DEALER_STUDIO_HELD_UPDATE_STORE=false` turns it off. A stored update whose only difference is a protected contact field is closed, leaving its one Unhappy 6. Holds with no stored copy are rechecked every 6 hours, outside the 20-per-sweep replay budget. Needs `INTEGRATION_CREDENTIALS_KEY`; no new columns.
- Fusion event store (`INBOUND_EVENT_STORE=true`): stored copies now also keep the dealer's permitted field edits (`FUSION_INBOUND_EDIT_FIELDS`), versioned (`_store_version: 2`). A held event that could not be stored replayably is answered 503 (marked FAILED) so Fusion redelivers it, instead of 202. The replay sweep also scans unfinished stored events directly (not only failed integration logs), applies them in event order, and closes a status superseded by a newer one without writing it.
- `crm-notify` responses carry `outcome` (`processed`, `unchanged`, `partial`, `failed`, `deferred`, `ignored`) and `failedIds`; each notification logs one `{"event":"crm_notify",...}` line with project, environment, correlation id, channel id, module, operation, record count and outcome (no token, no customer data). Failed records are re-read by the next `/cron/sync-modified-leads` run.
- `INTEGRATION_CREDENTIALS_KEY`: encryption key already required by dealer credential storage.
- `INTEGRATION_ALERT_FROM_EMAIL`: verified Catalyst sender.
- `INTEGRATION_ALERT_TO_EMAILS`: comma-separated MG and FI Digital immediate-alert recipients.
- `DAILY_ERROR_REPORT_TO_EMAILS`: comma-separated 12pm report recipients.
- `DEALER_UNAVAILABLE_REMINDER_TO_EMAILS` (optional): recipients of the daily "still Dealer Unavailable" reminder, sent with the 12pm report; unset means the daily report recipients. `DEALER_UNAVAILABLE_REMINDER=false` turns it off. On demand: `POST /cron/dealer-unavailable-reminder` (body `{"dryRun":true}` lists without emailing).
- `EMAIL_NOTIFICATION_ADAPTER` / `EMAIL_INBOUND_SECRET` (optional, off by default): open `POST /webhooks/email/:dealerCode` for email-only dealer CRMs (DealerSocket, AutoGate, Voyager), SHADOW mode only: notifications are read and matched, nothing is written to MG. The inbound-mail provider sends the secret (16+ characters) in `X-Email-Inbound-Secret`. Build and prove a CRM's template first with `POST /cron/email-notification-preview` (body `{dealerCode, template, email}`, read-only).
- `ALERT_BATCH_SIZE=100` (100 is also the default; max useful value is 500, the queue read cap): integration failures are queued into the `integration_alert_queue` datastore table (technical/reference fields only — no customer PII) and sent as one consolidated email once this many are pending.
- `ALERT_BATCH_WINDOW_MINUTES=30` (30 is also the default): if fewer than `ALERT_BATCH_SIZE` failures are queued, whatever is pending is still sent as one consolidated email once the oldest of them has waited this long. Flushed from the `/cron/fast-recover` sweep, so that cron must stay scheduled for window-based flushing to happen. Provision the `integration_alert_queue` table (columns `scenario_code`, `scenario_message`, `priority_for`, `dealer_code`, `lead_id`, `reason`, all string — the column is `priority_for`, not `priority`, since `priority` is a reserved word in Catalyst Data Store) before enabling this in an environment.
- `DUPLICATE_WINDOW_MINUTES=15` (15 is also the default).
- `UNHAPPY_3_ESCALATION_WINDOW_MINUTES=1440` or omit it in production.
- `DEALER_ACTION_SLA_MINUTES=1440` or omit it in production.
- `OUTBOUND_RETRY_INTERVAL_MINUTES=15` or omit it.
- `DEALER_WRITABLE_FIELDS`: comma-separated, MG-approved ownership matrix. The conservative default is `lead_status,enquiry_outcome,purchase_classification`. Do not add `dealer_remarks` unless MG first approves a real destination field; `Dealer_Remarks` does not exist.
- `ALLOW_INSECURE_WEBHOOKS` must be absent/false in production.
- `gemini_api_key` (lowercase, exact casing matters — `process.env` is case-sensitive) and optionally `GEMINI_MODEL` (defaults to `gemini-3.5-flash`): power the Overview.jsx AI assistant's Gemini tool-calling (`routes/aiAssistantRoutes.js`) and the OnDemand Dashboard's chat (`services/onDemandAiService.js`). Both read the same var — get one key configured, not two.
- `Sarvam_api_key` (exact casing) — optional; enables the AI assistant's voice input/output (speech-to-text + text-to-speech). Text-only chat works without it.
- `USAGE_LOG` — omit it (on by default). Each request writes one `[usage]` log line with its Data Store op counts, CRM calls and token refreshes, and every log line carries `[cid=…]` (COST_OPTIMIZATION_PLAN.md, Batch 1). Logging only; `USAGE_LOG=false` turns it off.
- `USAGE_ROLLUP` — omit it (on by default, needs `USAGE_LOG` on). Saves those usage counts as hourly totals per component in the `cost_usage_hourly` table (one insert per function instance about every 10 minutes). `USAGE_ROLLUP=false` turns the saving off.
- `COST_DASHBOARD_KEY` — a long random value (e.g. `node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"`). It is the access key for the internal cost page at `/server/mg_motors_au_function/internal/cost`. That page is not in the MG portal and has no Catalyst login. Without this var the page answers 404.

For each external dealer, complete and test the connection, generate a webhook secret, map every mandatory field shown in the UI, map every dealer status MG has approved, then register the webhook. Do not map `Junk Lead` to `Not Qualified`; both live AU008 and MG picklists contain the exact value `Junk Lead`.

For every dealer Zoho org, the field targeted by the mandatory `enquiry_id` mapping must be marked **unique / external ID**. Zoho delivery uses its supported [`/Leads/upsert`](https://www.zoho.com/crm/developer/docs/api/v8/upsert-records.html) endpoint with that field, so a timeout followed by retry resolves to the same dealer record. Do not substitute Email or Mobile: the register requires separate enquiries for the same customer when model, variant, or nature differs.

After deploying this build, open AU008's Connection tab and click **Renew Dealer Webhook** once. The renewal uses Zoho's 48-character derived callback token (the API maximum is 50), subscribes to `Leads.edit`, and enables affected-field details. Existing stored webhook credentials do not need to be exposed or replaced. Confirm the returned channel expiry and keep the 12–20 hour renewal schedule enabled.

For the AU008 demo, open Status Mapping, click **Load verified AU008 map**, review, and save. The canonical pairs are:

| MG | AU008 dealer |
|---|---|
| Not Contacted | Received / Acknowledged |
| Follow-up 1 | Follow-up 1 / In progress |
| Follow-up 2 | Follow-up 2 |
| Contacted | Contacted |
| Contact in Future | Nurture / Future |
| Not Qualified | Not Qualified |
| Dropped | Dropped |
| Lost | Lost (final) |
| Attempted to Contact | Attempted to Contact |
| Junk Lead | Junk Lead |
| Lost Lead | Lost Lead |
| Pre-Qualified | Pre-Qualified |

Saving also creates the reverse rows, so `Received / Acknowledged` writes MG `Not Contacted`. `Update Pending` is deliberately not sent to the dealer; it is MG's pre-delivery state. `Dealer Unavailable` and `Unattended Alert` are also MG-only scheduler states.

Confirm these datastore capabilities before deploy:

- `webhook_events.dedupe_key` has a unique constraint.
- `lead_integrations` has no duplicate `(integration_id, zoho_lead_id)` or `(integration_id, external_crm_lead_id)` pairs.
- `lead_integrations` supports `PENDING`, `FAILED`, `FAILED_CRITICAL`, `SYNCED`, `HELD`, `CONSENT_HOLD`, and `SLA_BREACH`, plus the retry/fingerprint columns used in code.
- `integration_logs` and `leads` include `happy_unhappy_path_name`, `happy_unhappy_path_message`, and preferably `happy_unhappy_path_priority`.
- `integration_logs.field_changes` can hold the JSON audit detail.

Create scheduler calls (all `POST`, all with `X-Cron-Secret`):

| Frequency | Endpoint | Purpose |
|---|---|---|
| Every 5–15 min | `/cron/retry-outbound-syncs` | Unhappy 1 retries; Unhappy 3 escalation; Happy 4 recovery |
| Every 5–15 min | `/cron/replay-inbound-events` | Replays Unhappy 4/7/9 held inbound events |
| Every 15 min | `/cron/check-lead-sla` | Unhappy 10 |
| Daily | `/cron/reconcile-dealer-leads` | Happy 2/5 missed-event reconciliation |
| Daily at 12pm | `/cron/daily-error-report` | MG error report (confirm the business timezone) |
| Every 12–20 hr | `/cron/renew-webhook` and `/cron/renew-dealer-webhooks` | Renew 23-hour Zoho channels |

## Demo matrix

| Path | Demo action | Expected evidence |
|---|---|---|
| Happy 1 | Submit one fully valid, unique enquiry to an active/configured dealer. | One dealer record and record ID; MG changes to Not Contacted only after acknowledgement; Happy 1 in timeline/log. |
| Happy 2 | Dealer changes status through Contacted, Not Qualified, Dropped, or Lost. | Approved MG status writes back; negative sales outcomes still show Happy 2. |
| Happy 3 | Submit every mandatory value identically within 15 minutes. Then change model or nature and submit again. | Exact repeat is `DUPLICATE_LINKED` and not sent; changed enquiry is sent. |
| Happy 4 | Make the dealer endpoint fail, restore it, then run retry cron. | Same idempotency key, one dealer record, prior failure retained, recovery shown as Happy 4. |
| Happy 5 | Dealer changes an approved dealer-owned field such as outcome or purchase classification. | MG receives the change, old/new values are audited, and no echo loop follows. |
| Unhappy 1 | Return timeout/5xx from dealer API for less than 24 hours. | `DELIVERY_FAILED`, retry metadata, immediate alert, Unhappy 1. |
| Unhappy 2 | Use a blank surname, all-zero/over-length mobile, malformed email, invalid postcode, or missing mandatory value. | `VALIDATION_HOLD`; no dealer API call; immediate alert and Unhappy 2. |
| Unhappy 3 | Keep a transport failure beyond the configured escalation window and run retry cron. | `FAILED_CRITICAL`, MG status Dealer Unavailable, P1 alert, Unhappy 3. |
| Unhappy 4 | Send an unmapped dealer status or make MG write-back fail. | Raw value is retained in the log, MG is not overwritten, event is held/replayed, Unhappy 4. |
| Unhappy 5 | Use no dealer, removed dealer, disabled/unconfigured integration, or incomplete mandatory maps. | `ROUTING_HOLD`; no dealer API call; Unhappy 5. |
| Unhappy 6 | Dealer attempts to change an MG-owned identity/contact/privacy field. | Change is not applied; both masked values and ownership decision are audited; Unhappy 6. |
| Unhappy 7 | Send dealer update before its `lead_integrations` mapping exists, then create the mapping and run replay cron. | Event remains PENDING, then re-fetches and applies after prerequisite exists. |
| Unhappy 8 | Set privacy consent false/missing/untranslatable while marketing is independently optional. | `CONSENT_HOLD`, no PII sent to dealer, P1 alert; missing marketing alone still delivers. |
| Unhappy 9 | Dealer sets exact `Junk Lead`. Also test `Lost (final)`. | MG status is set to `Not Qualified` (not `Junk Lead`), the dealer's own wording is retained as the rejection reason on the lead's activity log, and it alerts as Unhappy 9; Lost maps to MG `Lost` and is Happy 2. |
| Unhappy 10 | Leave a successfully acknowledged Not Contacted lead unchanged beyond the SLA and run SLA cron. | Integration health is checked first; MG becomes Unattended Alert; dealer/admin alert and Unhappy 10. |

## Verification

```bash
cd functions/mg_motors_au_function
npm test

cd ../../mg-motor-web
BUILD_PATH=/private/tmp/mg-motor-web-build node node_modules/react-scripts/bin/react-scripts.js build
```

For production, do not use shortened demo timers. Reset the Unhappy 3 and SLA windows to 1440 minutes before deployment.

## Demo go/no-go gate

Do not start the customer demo until all of these are green:

1. Deploy the function and web build from the same revision.
2. Set the production-safe environment variables above; confirm both 24-hour timers are `1440`.
3. Use **AU008**, not AU001; test the connection successfully.
4. Verify every mandatory dealer field API name, and make the mapped Inquiry ID field unique/external in AU008.
5. Click **Load verified AU008 map**, save, reload the page, and confirm the 12 canonical pairs remain exactly as listed.
6. Renew the AU008 webhook and confirm its channel registration succeeds.
7. Run one smoke sequence: valid new lead (Happy 1), dealer status `Contacted` (Happy 2), and dealer status `Junk Lead` (Unhappy 9). Confirm MG, AU008, Catalyst, and the activity log agree after each step.
8. Keep the four retry/replay/SLA/reconciliation schedulers enabled; confirm the daily-report recipient and timezone.

## Items that still require MG / environment confirmation

- Exact target field API names and field types for each dealer CRM.
- The complete MG-approved per-field ownership matrix; the code deliberately uses a conservative allow-list until sign-off.
- Whether MG approves mapping dealer remarks to the standard `Description` field; until then remarks are held as an ownership conflict rather than written to a nonexistent field.
- Whether the 24-hour SLA uses calendar hours or dealership trading hours.
- Production alert recipients, verified sender, business timezone, and Catalyst scheduler creation.
- Actual end-to-end testing against each dealer sandbox and MG's production-like Zoho environment.
