# OEM CRM → MG AU webhook: delivery status

**As of:** 19 Nov 2026, 18:35 AEDT · **Project:** MG AU Catalyst (`818000000022001`, Development)

## Update, 15 Dec 2026: resolved, Zoho is delivering

Zoho began delivering watch notifications to MG AU on **14 Dec 2026 at 21:00:39 AEDT**. Checked in the Catalyst access and application logs on 15 Dec, about 13:35 AEDT:

| Check | Result |
|---|---|
| Zoho POSTs to `/webhooks/crm-notify`, 19 Nov to 13 Dec | None (only a few GET probes, rejected with 401) |
| Zoho POSTs since 14 Dec, 21:00 AEDT | Steady, in bursts that follow user edits; all **HTTP 200** |
| Channel | `1795050009311` (the live channel; no new channel was needed) |
| `project` field in the `crm_notify` log line | `818000000022001` |
| Rejected deliveries (bad token) | None |
| Outcomes | `processed` and `unchanged` for Leads insert/update |
| Failures | 2 at 09:53 AEDT on 15 Dec, both for lead `44707000063149041`: several notifications for the same lead arrived within a second, and the extras were deferred because another sync held the lead's claim. That is expected; the catch-up sweep re-reads them. |

The cause of the fix is not visible from our side, because Catalyst logs show the sender only as its internal proxy address. If a Zoho ticket was raised, ask Zoho what changed, then close the ticket.

**Polling sweep reduced.** Now that the webhook carries changes in real time, the Catalyst cron `oem_lead_catchup` (`POST /cron/sync-modified-leads`) was changed on 15 Dec 2026 from every 10 minutes (`*/10 * * * *`) to **hourly at :07** (`7 * * * *`, Australia/Sydney), which reduces its runs from 144 to 24 a day. It is offset from :00 because the cron pool runs one job at a time and `fast-recover` runs at :00/:15/:30/:45. Nothing is missed: each run reads every OEM lead modified since the last clean run, with a 2-minute overlap.

**Trade-off:** if Zoho stops delivering again, OEM changes take up to an hour (not 10 minutes) to reach MG. To check, look for `{"event":"crm_notify",...}` lines in the application log; if they stop while users are editing leads, delivery has stopped again.

The rest of this document is the original 19 Nov investigation, kept for reference.

## Summary (19 Nov)

The OEM CRM watch webhook is not working because **Zoho is not sending notifications**. Everything on the MG AU side checks out. Leads still reach MG, but only through the 10-minute polling sweep (`/cron/sync-modified-leads`).

## Test lead (19 Nov 2026)

| | |
|---|---|
| Lead | `44707000061857416` |
| Created in the OEM CRM | 18:26:42 AEDT |
| Assigned dealer | Fusion Test Dealer (568026) |
| Webhook from Zoho (`POST /webhooks/crm-notify`) | ❌ None received |
| Arrived in MG | 18:30:33 AEDT, through the polling sweep that started at 18:30:32 (about 4 minutes later) |
| Pushed to the dealer | ✅ `SYNCED` (Fusion Test Dealer) |

## MG AU side (all checked)

| Check | Result |
|---|---|
| Watch channel in Zoho | ✅ `1795050009311` is active for **Leads** and **Dealers** (create, edit, delete) until 20 Nov 12:00 AEDT. Confirmed by Zoho's own `GET /crm/v8/actions/watch`. |
| Notify URL | ✅ Exactly `https://mg-motors-au-7007717417.development.catalystserverless.com.au/server/mg_motors_au_function/webhooks/crm-notify` |
| Security token | ✅ The token Zoho holds matches what the endpoint expects (checked as a match/no-match only, never printed) |
| Endpoint reachable from outside | ✅ Answers without a Catalyst login; the request reaches the Express route |
| OAuth scope | ✅ `ZohoCRM.modules.ALL`, `ZohoCRM.settings.ALL`, `ZohoCRM.notifications.ALL`, `ZohoCRM.users.READ`, `ZohoCRM.org.READ` |
| Code and config | ✅ Deployed (`main`, commit `ce4c564`); `PUBLIC_FUNCTION_BASE_URL` and `OEM_WATCH_REGISTRATION_ENABLED=true` are set |

## Evidence that Zoho is not delivering

- **19 Nov, 13:06–13:21 AEDT:** other Zoho users changed at least 8 Leads and 2 Dealers records. **No notification arrived.**
- **19 Nov, 18:26:42 AEDT:** test lead `44707000061857416` was created. **No notification arrived.**
  - It was created by the integration user (the same user that owns the channel), but that does not explain the other users' edits above.
- **Since the channel was registered (19 Nov, 12:00 AEDT):** not one call from Zoho has reached `/webhooks/crm-notify`. The only calls were our own manual tests.

## Possible causes (on Zoho's side; only Zoho can confirm)

1. **Delivery for this channel is paused or blocked on Zoho's side,** for example after the trial project's endpoint returned many HTTP 401 errors on 17–18 Nov.
2. **Zoho cannot reach the MG AU Catalyst address** (`*.catalystserverless.com.au`) and does not report the failure.
3. **An event-eligibility rule** applies that is not visible from the API.

## Impact

- **No data is lost:** every OEM change still reaches MG through polling within about 10 minutes.
- **Updates are slower:** up to 10 minutes instead of a few seconds.

## Next steps

1. **Raise a ticket with Zoho CRM support** and include:
   - Org: `44707000000000037`
   - Channel: `1795050009311` (events `Leads.all`, `Dealers.all`)
   - Notify URL: `https://mg-motors-au-7007717417.development.catalystserverless.com.au/server/mg_motors_au_function/webhooks/crm-notify`
   - Example records:
     - `44707000061857416`, created 19 Nov 2026 18:26:42 AEDT
     - `44707000061813121`, edited 19 Nov 2026 13:20:50 AEDT by another user
   - Question: *"Was a notification attempted for these records on this channel, and what was the response or error?"*
2. **Optional extra test:** a different Zoho user (not the integration account) edits test lead `44707000061857416`, and we check the endpoint for a delivery within seconds.
3. **Once Zoho delivers again:** each notification writes a `{"event":"crm_notify",...}` log line. Confirm its `project` field reads `818000000022001` before enabling `LEAD_EXCHANGE_OWNER_PROJECT_ID` (see `functions/mg_motors_au_function/LEAD_EXCHANGE_DEMO_RUNBOOK.md`).

## Related

- `OEM_Webhook_Analysis_2026-11-19.md`: the senior developer's review (rev 2)
- The code fixes for that review (channel renewal in place, write ownership, `crm-notify` outcomes, stale-event protection, event-store replay) are deployed in commit `ce4c564`.
