# MG AU OEM Webhook Analysis (rev 2)

**As of:** 19 Nov 2026 · **Scope:** Zoho OEM CRM watch channel → MG AU Catalyst `/webhooks/crm-notify`, the trial → MG AU cutover, and Fusion SD recovery
**Revision:** rev 2 incorporates a code-level review of rev 1 (kept as `OEM_Webhook_Analysis_2026-11-19_v1.md`). Rev 1 overstated several conclusions; they are corrected below.

**Summary.** The evidence shows a real cutover problem: the trial project is still live and still writes to the OEM CRM. It does **not** establish why OEM notifications stopped, or why none has been seen at MG AU. The suspension and same-DC theories are still unconfirmed. The code also has defects in channel renewal and Fusion recovery that must be fixed or worked around **before** any historical replay.

**Recommended order:** (1) one owner for each write path, and safe Fusion recovery; (2) fixes to the channel lifecycle; (3) a controlled diagnosis of Zoho delivery.

**Verification scope.** The five main implementation files match the "Latest" ZIP. This verifies the reviewed code, **not** the deployed builds, historical logs or live configuration.

---

## 1. What the evidence supports

1. **Zoho delivered to the trial on 18 Nov.** The trial returned HTTP 200 to about 35 `crm-notify` POSTs between 08:18 and 08:57 IST. *HTTP 200 shows the request was received and processed without throwing. It does not show that the records synced* (see 4.5).
2. **The last POST seen at the trial was at 09:57 IST on 18 Nov,** about 13 hours before the expiry stored for channel `1794940146210` (22:59 IST). It is not known why delivery stopped.
3. **No delivery to MG AU has been shown in the available evidence.** MG AU's logs, `webhook_channels` table and configuration have **not** been inspected, so "never received" cannot be claimed.
4. **The trial rejected POSTs with 401** on 17 Nov (14:26–15:54 IST) and on 18 Nov (09:50–09:57 IST), after `ZOHO_WEBHOOK_TOKEN` was changed to a `disabled-…` value.
5. **The trial is still live for Fusion SD** and still issues OEM writes on 19 Nov (section 5).

## 2. Timeline (newest first)

| Time (IST) | Event | Confidence / caveat |
|---|---|---|
| 19 Nov 09:53–09:55 | ~24 Fusion requests from dealer 411802 to the trial, rejected 401 | Request count, not event count: retries may cover fewer unique events. Rejected bodies were **not stored** |
| 19 Nov 09:44 | Fusion webhook from dealer 223201 answered 202 by the trial ("5 inserts, 1 update") | 202 means accepted, held, unmapped or already processing, **not** completed. The inserts may be event, audit or queue rows rather than lead updates |
| 19 Nov 06:54 | Trial logs `Updating OEM lead 44707000061042612` | The log line is written **before** the API call. Confirm the write with the CRM response or the record's audit history |
| 19 Nov 06:30:09 | MG AU OEM channel ID `1795050009311` generated | Date.now() gives the time the ID was **generated**, not proof that registration succeeded |
| 19 Nov 03:50 | Trial logs an OEM write for lead 44707000060232031 (Reason_for_Lost / Lost_Date) | Same caveat as 06:54 |
| 18 Nov 22:59 | Stored expiry of trial channel `1794940146210` | From the local table, not from Zoho |
| 18 Nov 09:57 | Last Zoho POST seen at the trial (401) | Only the trial's logs were searched. Each log query returns at most 50 entries |
| 18 Nov 09:50–09:57 | Zoho POSTs to the trial rejected 401 | |
| 18 Nov 08:18–08:57 | ~35 Zoho POSTs to the trial answered 200 | Business outcome not verified |
| 17 Nov 23:59:06 | Trial channel ID `1794940146210` generated (`Dealers.all`, `Leads.all`) | Same caveat as 06:30:09 |
| 17 Nov 14:26–15:54 | ~40 Zoho POSTs to the trial rejected 401 | |

## 3. Corrections to rev 1

| Rev 1 claim | Correction |
|---|---|
| MG AU has "never received" notifications | Not established. Correct wording: "no delivery demonstrated in the available evidence". |
| The trial updated the OEM CRM at 06:54 | The log line comes before the request. Unconfirmed until it is matched to a successful CRM response or the audit history. |
| HTTP 200 proves sync, and Fusion 202 proves completion | Incorrect. `crm-notify` returns 200 even when `recordsFailed > 0` (reproduced: `{status:'Failed', recordsFailed:1}` → 200). Fusion 202 covers held, unmapped and already-processing events. |
| MG AU is missing all Fusion status changes | Too broad. Trial → OEM writes that succeeded reach MG AU through the 10-minute OEM poll, which maps `Lead_Status` and `Enquiry_Outcome`. What is missing is the event history, the verification evidence and the dealer-action metadata. |
| Migration copied the trial's channel row, so MG AU's first registration deleted the trial channel (rev 1 hypothesis 3) | Unproven. `migration/copyData.js` copies `webhook_channels` **only with `--cutover`**. It is not known whether that flag was used. Deregistration deletes the **remote** Zoho channel, not the local row. |
| Any access-log entry means Zoho was blocked before the function | Incorrect. An entry shows only that a request reached that logging layer. The sender, status code and a matching application log entry decide what happened. |
| If neither A/B endpoint receives, the OAuth user is suspended | Inconclusive. Expiry, a bad registration, event eligibility, permissions, the wrong org and dispatch delay all remain possible. |
| Zoho allows only one subscription per OAuth user | Do not rely on this. The local code comments contradict each other, and Zoho documents multiple channels. |

## 4. Code defects found (verified against the ZIP code)

### 4.1 High: renewal can delete a working channel and leave nothing in its place
`services/zohoWebhookService.js:59` calls `deregisterExistingChannel()` **before** it POSTs the new channel.
- If the DELETE succeeds and the POST fails, there is no subscription (reproduced).
- If the POST succeeds and the local `insertRow` fails, a live channel exists that local tracking does not know about.
- The "current channel" is chosen as the newest matching row, not by project, environment or CRM org/user.
- Zoho warns that deleting and recreating a channel can miss notifications in the gap.

**Fix:** renew in place (PATCH/PUT on the existing channel). Read back its URL, events and expiry from Zoho and persist them. Record ownership by project, environment and org/user.

### 4.2 High: replaying old Fusion events can overwrite newer state
`adapters/fusionSdInbound.js:63` carries `pushed_at` only into timeline metadata. It does not stop an older event from overwriting a newer state (reproduced: a newer *Prospect Lost* set Not Qualified, then an older *Lost* changed it to Lost Lead; both wrote to the OEM).
Replay also fills some missing action dates with the processing date and stamps the dealer-action clock at processing time. A replay today would record an old customer action as happening today.

**Fix:** under the lead's mutation lock, store the last applied provider version or a trusted event timestamp. Quarantine stale or ambiguous events. For recovery, establish the current authoritative state first and compute a proposed change, then apply it.

### 4.3 High: the event store cannot replay every event
- `crmIntegrationService.js:3461`: with `FUSION_INBOUND_V2` on, the stored payload keeps only `FUSION_REPLAY_FIELDS` plus fields whose names contain "status". Name and postcode edits are dropped. An edit-only event is stored without its edits, and replay returns `NO_STORED_EVENT` (reproduced).
- `crmIntegrationService.js:2536`: replay scans only the newest **10** stored events for a lead (`STORED_EVENTS_TO_SCAN`), and only events that carry a status.
- If encryption fails, or the payload is over 10,000 characters, metadata is kept without a replayable body.
- The scheduler picks events from failed integration logs, not from all unfinished stored events.
- Events the trial processed successfully are not transferred to MG AU automatically.

**Fix:** store a versioned, encrypted copy of every permitted update; support replaying field-only events; scan unfinished events directly; acknowledge deferred work only after its recovery data is stored durably. **Before migrating, count how many events have a usable, decryptable payload.** `INBOUND_EVENT_STORE=true` does not answer that on its own.

### 4.4 High: cutover must stop every trial write path
Setting `inbound_enabled=false` stops Fusion inbound and is rechecked during inbound replay. It does **not** stop outbound retries, OEM polling (which can push updates to dealer CRMs), SLA updates or other integrations. `fast-recover` (`routes/cronRoutes.js:318`) calls several of these independently. Changing the webhook token, or turning off only webhook registration, does not stop all writers either. Locks in two separate Catalyst projects do not coordinate with each other.

**Fix:** list every trial mutation path and stop each one; drain in-flight work; enforce project ownership at the central OEM and dealer-CRM write boundaries.

### 4.5 High: "request received" and "processing succeeded" are reported as one
`routes/webhookRoutes.js:89` returns 200 once the sync call resolves, whatever its result says.

**Fix:** report authenticated receipt, durable acceptance, pending, success, partial failure and rejection as separate outcomes. Keep failed OEM record IDs for retry, or return a retryable error. Add structured log fields: project/build, correlation ID, channel ID, module, operation, record count and outcome. Keep tokens and customer payloads out of logs.

### 4.6 Medium: 23-hour expiry with a daily renewal
`zohoWebhookService.js:62` requests 23 hours. With a 24-hour schedule there is about a 1-hour gap every day. This is a reliability defect in its own right, but it does **not** explain the 13-hour early stop.

**Fix:** renew based on remaining lifetime, with a generous retry margin and an expiry alert. Use a durable renewal lock: `guardSweep` only protects a single warm instance.

## 5. Trial still live for Fusion (cutover risk)

| Dealer | Integration in trial | 19 Nov |
|---|---|---|
| 223201 | FUSION_SD, ACTIVE, inbound on | 202 at 09:44 IST (completion unverified) |
| 411802 | FUSION_SD, CONNECTED, inbound on | ~24 requests rejected 401 at 09:53–09:55 IST |
| 568026 | FUSION_SD, ACTIVE, inbound on | Listed in `FUSION_WEBHOOK_DEALER_CODES` |

Impact:
- **Two middlewares can write to the same OEM CRM**, and their locks do not coordinate.
- **What MG AU has:** current `Lead_Status` and `Enquiry_Outcome` for trial writes that succeeded (through polling).
- **What MG AU does not have:** the Fusion receipts, verification evidence and dealer-action history.
- **The 401-rejected events cannot be recovered from the middleware.** Their bodies were never stored. Fusion must resend or export them, unless another retained copy exists. The Fusion adapter also has no supported lead read-back for automatic reconciliation.

Keep four separate recovery lists: **(a)** current-state discrepancies, **(b)** accepted events missing from MG AU, **(c)** rejected deliveries (counted by unique event ID), **(d)** history that cannot be recovered.

## 6. Revised investigation and recovery sequence

1. **Establish what is actually deployed.** For both projects, record the deployed build, callback URL, feature flags, active schedules, latest clean polling checkpoint and actual channel state. The handover document describes deployment lag, so do not assume local safeguards are live.
2. **Query both known channels by ID** on `https://www.zohoapis.com.au`:
   ```
   GET /crm/v8/actions/watch?channel_id=1795050009311
   GET /crm/v8/actions/watch?channel_id=1794940146210
   ```
   Zoho's parameter documentation marks `channel_id` as mandatory, although its sample omits it. Redact any tokens returned. If an expired channel is absent today, that does not show when its deliveries stopped.
3. **Make one controlled CRM change and trace it through every layer.** Confirm the record changed, then check gateway receipt (access log, with sender and status), the authentication result, the processing outcome and the final local state. Keep channel and event conditions comparable. If neither endpoint receives, record the result as **inconclusive**, not as suspension.
4. **Preserve the trial's evidence before retiring it or rotating keys.** A cross-project importer needs integration-ID and dedupe-key remapping, plus either compatible encryption or a controlled decrypt and re-encrypt. Keep the original event identity and timestamps. **Do not rotate the encryption key until retained events can still be decrypted.**
5. **Cut over one dealer at a time, then reconcile.** In MG AU, confirm a real signed delivery and completed processing. Set a cutover boundary, stop the trial's writers (4.4) and apply a reviewed recovery diff that rejects stale events (4.2). Old signed HTTP requests cannot be resent as they are, because verification rejects timestamps more than 5 minutes old.
6. **A workflow webhook is a separate integration, not a test of the watch channel.** A body with only the token is not enough: the route needs a JSON envelope with `module: "Leads"`, and ideally `ids`. Without them it returns 202 and ignores the notification.

## 7. Root-cause status (not ranked)

| Hypothesis | Status |
|---|---|
| Zoho AU cannot or will not deliver to `*.catalystserverless.com.au` (network path or same-DC policy) | Hypothesis. No direct evidence |
| Zoho suspended or throttled notifications after the 401s | Hypothesis. Timing is suggestive. Not documented by Zoho |
| MG AU's registration deleted the trial channel | Unproven. Depends on whether `--cutover` was used (section 3) |
| MG AU's channel was never registered, has expired, or has the wrong URL, events or org | Open. Step 6.2 answers this |
| Event eligibility or permissions (for example API edits by the same user) | Open. Step 6.3 controls for it |

## 8. Actions

| # | Action | Owner | Priority |
|---|---|---|---|
| 1 | List every trial writer and stop it (inbound, outbound retry, OEM poll, SLA, fast-recover); enforce write ownership by project | _TBD_ | High |
| 2 | Count stored trial events: total, decryptable, replayable, field-only, over-size | _TBD_ | High |
| 3 | Ask Fusion to resend or export the events rejected with 401 (dealer 411802 and others), by unique event ID | _TBD_ | High |
| 4 | Add stale-event protection and correct historical date handling **before** any replay | _TBD_ | High |
| 5 | Record what is deployed in both projects (step 6.1); query both channels (step 6.2) | _TBD_ | High |
| 6 | Change renewal to update the channel in place, persist what Zoho reads back, and record ownership | _TBD_ | High |
| 7 | Separate receipt, acceptance and success outcomes; keep failed IDs; add structured log fields | _TBD_ | High |
| 8 | Renew by remaining lifetime, with an expiry alert and a durable lock | _TBD_ | Medium |
| 9 | Run the controlled trace across layers (step 6.3); escalate to Zoho only with the correlated evidence | _TBD_ | Medium |
| 10 | Preserve the trial's evidence and key material before retiring it (step 6.4) | _TBD_ | Medium |
| 11 | Repoint Fusion dealers one at a time after actions 1, 4 and 9 (step 6.5) | _TBD_ | Medium |
| 12 | Move the trial function's secrets out of plain-text env vars, after action 10 | _TBD_ | Medium |

## 9. Evidence and scope

| Item | Value |
|---|---|
| MG AU Catalyst project | 818000000022001 (AU DC, `mg-motors-au-7007717417.development`) |
| Trial Catalyst project | 37148000000359003 (India DC, `mg-motors-au-60069659585.development`), function 37148000000358002 |
| MG AU OEM channel | 1795050009311 (ID generated 19 Nov 06:30:09 IST) |
| Last trial OEM channel | 1794940146210 (ID generated 17 Nov 23:59:06 IST; stored expiry 18 Nov 22:59 IST) |
| OEM lead with logged write and no MG AU delivery seen | 44707000061042612, 19 Nov 06:54 IST |
| OEM API domain | `https://www.zohoapis.com.au` |
| Watch events | `Dealers.all`, `Leads.all` |

**Sources:** the trial's `webhook_channels` and `dealer_integrations` tables (ZCQL) and its application logs (17–19 Nov); a code review of `zohoWebhookService.js`, `webhookRoutes.js`, `cronRoutes.js`, `fusionSdInbound.js`, `crmIntegrationService.js`, `leadSyncService.js` and `migration/copyData.js`.

**Validation of the review:** 54 OEM, 36 Fusion and 8 migration tests passed, and the four defects were reproduced in isolation (local mocks, Node 18). The HTTP-level tests could not run because the sandbox does not allow localhost listeners. None of this certifies production delivery.

**Not checked:** the MG AU project directly (access logs, `webhook_channels`, env vars); the live channel state; CRM audit history for the logged OEM writes; whether migration was run with `--cutover`.
