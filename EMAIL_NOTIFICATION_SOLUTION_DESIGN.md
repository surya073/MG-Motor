# Email-Notification Lead Exchange: Solution Design

MG Motor AU Lead Exchange. Written 17 Dec 2026 from the 10 Dec and 15 Dec 2026 weekly meetings.
Status: design for a trial on our own test account, then a pilot with one DealerSocket dealer.
The installable "agent" fallback is out of scope here (parked).

---

## 1. What the two meetings decided

### 10 Dec 2026: Weekly project check-in

| # | Point | Who / source |
|---|---|---|
| 1 | **DealerSocket (Pentana) will not integrate.** They quoted about $100k, first with a 2-year timeline and later 3 months. They hold **20 MG dealers**, so this is the largest gap in data completeness. | Mel |
| 2 | **Go around the CRM provider.** Ask each dealer's IT team to set something up inside their own DealerSocket, which should cost them nothing extra. | Mel |
| 3 | **Notification-based integration (Mel's proven approach).** The dealer's system emails our system whenever a record is created or changed, and we use that email to update the record. She has done this before for another brand. | Mel |
| 4 | **We design the notification template; the dealer pastes it in.** That way we get only the fields we asked for, with no email signatures, headers or free text, so the data needs very little cleaning. She prefers a DMS notification or workflow over a generic email parser. | Mel |
| 5 | **Template-lock warning.** Put red bold text at the top: *"This template cannot be modified without notifying MG Digital Projects, otherwise you will no longer get your leads"*, plus a contact address. Dealer admins will change templates unless warned. | Mel |
| 6 | **This is already in our SOW.** It is the email fallback: send leads in a structured email to dealers that cannot take an API, and update the CRM from the dealer's email responses. | FI Digital |
| 7 | **Unique identifiers.** The dealer is identified by the **Zoho record ID of the dealer**, which never changes. Dealer code is only a secondary key because admins sometimes edit it. Each lead is identified by the MG lead record ID, which has to travel out on the email and come back on the response. | Mel + FI |
| 8 | **Priorities, in order:** customer data security first, then reliability. *"Rubbish data is useless. If you're not sure it can give back good data, we won't deliver it."* | Mel |
| 9 | **Dealer IT teams are friendly but not API-literate**, so every dealer-side step has to be copy-and-paste simple. | Mel |
| 10 | **Next step.** Mel will introduce a trusted DealerSocket dealer with a good IT team once we have a plan. December is quiet, so it is a good time for a test. | Mel |

### 15 Dec 2026: Weekly meeting

| # | Point | Who / source |
|---|---|---|
| 1 | **The custom adapter is mainly for DealerSocket.** AutoGate, Voyager and other one-off CRMs come later and are low priority (one or two dealers each). | Mel |
| 2 | **Fields.** DealerSocket has all the standard fields (first name, last name, email, mobile and so on). The hard ones will be **marketing opt-in and privacy**. Mel will arrange a **screen-share with a trusted dealer** to identify the exact field names. That dealer must not tell Pentana. | Mel |
| 3 | **Status.** It is fine if we only get *Not Contacted → Contacted* and nothing in between. | Mel |
| 4 | **First action.** Set up a notification so that *any change on the record* emails us. **The time of that notification is the First Action timestamp.** | Mel |
| 5 | **Outcome.** A **separate notification fires when the outcome field is set.** | Mel |
| 6 | **Manual end-of-day emails from dealer staff are rejected.** Sales staff will not keep them up, and the data would be incomplete or bad. **Rely on automation only.** | Mel |
| 7 | **AI agent at the dealer is a possible last-resort fallback.** Parked, out of scope for this design. | Mel |
| 8 | **Privacy sense check.** MG leads sent to dealers raise no concern. Dealer-originated leads (Phase 3) would need a dealer agreement later. | Mel |
| 9 | **Today's state.** MG already emails each inquiry to the dealer within about a minute (MG CRM email, the current fallback). | Mel |
| 10 | **Cross-cutting rules that also apply here.** (a) If the test drive date is earlier than First Action, First Action = test drive date. (b) Status *Not Qualified* → outcome *Lost*, and Closed Date = the day it was marked. | Mel + FI |

### What the functionality must do, in one paragraph

For a dealer whose CRM offers no API (DealerSocket first), the middleware **sends each MG lead to the dealer
by email in a structured format, carrying MG's unique reference**. The **dealer's CRM then sends automated
notification emails** back to a middleware inbox, using a locked template we designed: one when the lead is
created, one when anything changes on it, and one when the outcome is set. The middleware **reads only the
templated block** and identifies the dealer by its Zoho ID and sender. It **matches the lead** by MG
reference, or else by email or mobile within that dealer, and never guesses between candidates. It then
**updates MG's CRM** with the status, First Action time, outcome and consent fields, using the same rules
and safeguards as the API dealers. It runs **alongside the existing API integrations without changing
them**, and stays in a no-write "shadow" mode until real notifications prove the template.

---

## 2. Options researched

### 2.1 Outbound: how the lead reaches the dealer

| Option | How it works | Dealer effort | Verdict |
|---|---|---|---|
| **A. ADF/XML email to the dealer's CRM lead-intake address** | ADF (Auto-lead Data Format) is the automotive industry's XML standard for lead emails. DealerSocket and Pentana DealerPRO import ADF emails natively and create the lead in the CRM automatically. Third-party lead providers commonly deliver leads to DealerSocket this way. | Low: give us their intake address. Many dealers already have one for web or third-party leads. | **Recommended primary.** The lead lands *inside* DealerSocket with our ID, and nobody retypes it. |
| **B. Structured readable email to the sales manager** | A fixed-layout HTML and plain-text email with labelled fields. | None. | **Keep as the human copy.** It is essentially what MG CRM already sends today. |
| C. Email with CSV/XLSX attachment | One file per lead. | High, because someone must import it. | Rejected. Manual work. |

The ADF facts come from vendor and integrator pages. The exact intake-address menu path in the AU
DealerSocket build is **unverified**, because sources disagree between *Admin > Lead Sources* and *Admin >
Lead Routing*. Confirm it on the dealer screen-share. If a dealer has no ADF intake, use option B alone,
and their staff create the lead as they do today.

### 2.2 Inbound: how the update gets back

| Option | Verdict |
|---|---|
| **1. CRM workflow or notification email using our locked template** (fires on create, any change, outcome) | **Primary.** This is Mel's proven method. It is automated, and we receive only the fields we asked for. |
| **2. A DealerSocket scheduled report emailed daily as CSV/XLSX** (the dealer's open MG leads with status and outcome) | **Recommended backstop**, if the dealer's CRM can schedule reports. It catches any missed notification. It is automated, not manual, so it is not the rejected "end-of-day email from staff". Our parser already reads CSV/XLSX attachments. |
| 3. Manual email from dealer staff | Rejected in the 15 Dec meeting. |
| 4. Installable agent | Parked. |

### 2.3 Receiving mail into the middleware

| Option | Pros | Cons | Verdict |
|---|---|---|---|
| **Z1. Zoho Mail mailbox + Zoho Mail Outgoing Webhook → Catalyst** | Stays inside the Zoho stack MG already trusts (data security, no new sub-processor for customer data). The webhook can be filtered (for example *From contains*, or a tag). Requests are **HMAC-SHA256 signed** (`X-Hook-Signature`). The payload carries `subject`, `fromAddress`, `toAddress`, `html`, `messageId`, `receivedTime`. | Attachments are not in the webhook body, so they need a Zoho Mail API fetch. The webhook is **auto-disabled if our endpoint stays unresponsive**. Retry behaviour is not documented. | **Recommended primary.** |
| **Z2. Zoho Mail API poll from Catalyst cron** (list the folder, get the content, move it to *Processed*) | Robust and catches anything the webhook missed. It also fetches attachments for the daily report. It fits the existing `/cron/fast-recover` pattern. | It adds up to a few minutes of latency and uses an OAuth refresh token (`ZohoMail.messages.READ` / `.ALL`). | **Recommended backstop to Z1.** Both feed the same processor. |
| P. Postmark / Mailgun / SendGrid inbound parse | The quickest to stand up, and our `emailMessage.js` already accepts the Postmark and Mailgun shapes. | A new third-party processor holds MG customer PII, which has DSA and data-residency implications. Postmark uses basic-auth only, with no HMAC. | Fallback only, if Zoho Mail is not available. |
| C. Cloudflare Email Workers | Free. | Needs the domain's DNS on Cloudflare, and we would write the MIME parsing ourselves. | Not a fit. |
| F. Zoho Flow (Mail → Catalyst) | No-code. | An extra hop with less control and observability. | Not needed. |

**Quickest, safest path:** Z1 + Z2 on a dedicated Zoho Mail mailbox. For the trial, any Zoho Mail mailbox
we control will do.

---

## 3. Solution design

### 3.1 Architecture

```
 MG Zoho CRM ──(existing outbound trigger)──► Middleware (Catalyst function)
                                                │
                                                │ crm_type = EMAIL_NOTIFICATION
                                                ▼
                                      emailNotificationAdapter.createLead
                                        ├─ ADF/XML email ──► dealer DealerSocket intake address
                                        │                      (lead auto-created, MG Ref inside)
                                        └─ readable copy ──► dealer sales manager (optional;
                                                               MG CRM already sends one)

 Dealer DealerSocket ──(3 workflow notifications, locked template)──►  lx-inbox@<domain> (Zoho Mail)
                                                                          │
                     ┌────────────────────────────────────────────────────┤
                     │ Z1: Outgoing Webhook (HMAC signed, near real time) │ Z2: cron poll (backstop,
                     ▼                                                    ▼     + report attachments)
              POST /webhooks/email-inbox ──────────► processInboundEmail (existing, shadow → live)
                                                       1. dedupe (Message-ID → webhook_events)
                                                       2. identify dealer (sender allow-list + Dealer ID in body)
                                                       3. extract the block between markers only
                                                       4. version check (template changed? → alert)
                                                       5. match lead (MG Ref > Enquiry ID > email > mobile, within dealer)
                                                       6. map status/outcome, First Action = notification time
                                                       7. apply through the existing inbound engine → MG CRM
```

### 3.2 Running in parallel with existing dealers

- **New `crm_type = EMAIL_NOTIFICATION`.** One adapter file under `adapters/`, plus one line in the `ADAPTERS`
  map in `crmAdapterFactory.js`. This follows the existing adapter pattern, so `crmIntegrationService`,
  the retry scheduler, SLA, logs and alerts are reused unchanged. Fusion SD, Dealer Studio, AutoPlay,
  Indiqator and Star Auto are not touched.
  - `createLead`: render ADF/XML and the readable copy, then send through the existing mail path (Catalyst Mail
    or the SMTP transport `integrationAlertService` already uses). The external ID is the MG Ref plus the
    outbound Message-ID.
  - `updateLead`: send an ADF email with `status="resend"` only for fields MG owns. Otherwise it does nothing.
  - `getLead`: declared unsupported (`capabilities.getLead = false`), so reconciliation sweeps skip it.
  - `testConnection`: send a `[TEST]` email to the dealer's intake and contact addresses.
- **Inbound uses the existing shadow-mode foundation** (`services/integrations/emailNotifications/`). It
  already has the normaliser, template parser (body fields and CSV/XLSX rows), lead matcher, verdicts and the
  `/cron/email-notification-preview` route. It needs three additions:
  1. A **Zoho Mail payload shape** in `emailMessage.js` (`fromAddress`, `toAddress`, `html`, `messageId`,
     `receivedTime`).
  2. A **single-inbox route** (`/webhooks/email-inbox`) that checks `X-Hook-Signature` and resolves the dealer
     from sender and body, alongside the per-dealer `/webhooks/email/:dealerCode` route.
  3. A **live apply step** that hands a `WOULD_APPLY` result to the existing inbound engine. That engine
     already handles field ownership, echo fingerprint, out-of-order events, consent hold and the First
     Action and Closed Date write-back, so an email is just another inbound source.
- **Per-dealer switch.** It stays off unless `EMAIL_NOTIFICATION_ADAPTER=true`, the dealer's integration is
  `EMAIL_NOTIFICATION`, and that dealer's `inbound_mode` is set to `SHADOW` or `LIVE`. Shadow is the default.

### 3.3 Identification (the 10 Dec "unique identifier" requirement)

| Level | Identifier | Where it travels |
|---|---|---|
| Dealer | **MG Zoho dealer record ID** (primary, never changes). Dealer code is secondary. | Hard-coded into that dealer's copy of the notification template, and checked against the sender allow-list on the integration. Both must agree. |
| Lead | **MG lead record ID (MG Ref)**, then MG Enquiry ID | Out: ADF `<id sequence="1" source="MG Motor AU">`, plus `MG Ref:` in the comments or customer-message field. Back: a merge field in the template. |
| Lead (fallback) | Customer email, then mobile, **within that dealer only** | Already in the matcher. If more than one lead matches, the result is AMBIGUOUS and is held, never guessed. |
| Email | Message-ID | Deduplication. |

### 3.4 The locked notification template (dealer pastes this in)

One template layout, set up as three triggers in the dealer's CRM. The merge-field names in `{…}` are
filled in from the DealerSocket screen-share.

```
⚠ DO NOT EDIT THIS NOTIFICATION. Managed by MG Motor Digital Projects.
  Changing it stops MG leads reaching you. Contact: <MG Digital Projects address>

#MGLX-BEGIN v1#
Event: {LEAD_CREATED | LEAD_UPDATED | OUTCOME_SET}
MG Dealer ID: 4567000001234567          <- fixed per dealer, typed once
MG Ref: {lead.source_lead_id / comments}
Dealer Lead ID: {lead.id}
Customer Email: {customer.email}
Customer Mobile: {customer.mobile}
Lead Status: {lead.status}
Enquiry Outcome: {lead.outcome}
Test Drive Date: {appointment.date}
Marketing Opt-in: {customer.marketing_consent}
Privacy Accepted: {customer.privacy_consent}
Event Time: {now}
#MGLX-END#
```

Design rules:
- **Parse only between `#MGLX-BEGIN` and `#MGLX-END#`.** Signatures, disclaimers, reply chains and
  headers are ignored by construction. This answers the 10 Dec "how do we clean the data" question.
- **Version tag (`v1`).** If the markers or version are missing, or a required line is gone, the result is
  **UNPARSED (template changed)**. That raises an immediate alert to MG Digital Projects and FI Digital, as
  Mel's warning asked. Nothing is written.
- Event time: the email's received time is authoritative for **First Action**, as decided on 15 Dec. A
  template `Event Time` is used only to order events.
- Missing optional lines, such as consent the CRM cannot expose, leave the MG field untouched. They are
  never blanked.

### 3.5 Mapping to MG

| Notification | MG change |
|---|---|
| `LEAD_CREATED` | Acknowledgement: store the Dealer Lead ID against the mapping and stamp MG's acknowledgement fields. Status stays *Not Contacted*. |
| `LEAD_UPDATED` (any change) | **First Action date = notification received time** (set once). Status mapped through `statusMap`, for example dealer *Contacted* → MG *Contacted*. Existing rule: if the Test Drive Date is earlier, First Action = Test Drive Date. |
| `OUTCOME_SET` | Enquiry Outcome mapped through `outcomeMap` (for example *Sold* → *Purchase*, *Lost* → *Lost*). Closed Date is stamped by the existing write-back. *Not Qualified* → outcome *Lost* plus Closed Date. |
| Consent lines | `receive_marketing_updates` and `accept_privacy_policy`, only when present. |
| Unknown dealer value | UNMAPPED: held and listed in the daily report, so the map gets extended. Never guessed. |

### 3.6 Reliability and safety (Mel's "no rubbish data")

- **Shadow first.** Every notification is judged and logged with the verdict, but **nothing is written**
  until a dealer has had a clean run (proposed: 20 consecutive notifications, 0 UNPARSED, 0 wrong matches,
  reviewed in the preview report).
- **Authenticity checks:** the Zoho webhook HMAC, the sender on that dealer's allow-list, the Dealer ID in
  the body, and the matched lead belonging to that dealer. All four must pass.
- **Delivery and ordering:** dedupe on Message-ID. Events older than MG's last status change are
  OUT_OF_ORDER and skipped, which is existing logic.
- **Silence detection:** a lead with no notification is caught by the existing SLA monitor (Unhappy 10).
  The Z2 poll and the optional daily report fill gaps left by a disabled webhook.
- **Alerts:** a template change, an inbox webhook disabled, or a dealer with no notifications for N days
  sends an immediate email. UNMATCHED, AMBIGUOUS and UNMAPPED go into the existing daily error digest.
- **Data security:** customer PII stays in Zoho Mail, Catalyst and the Zoho CRM ecosystem. The mailbox has
  limited access, and processed mail is moved to a *Processed* folder with a retention period aligned to
  `webhookEventRetention`.

---

## 4. Trial plan (our own email addresses, test account)

| Step | Action |
|---|---|
| 1 | Create a test dealer integration with `crm_type = EMAIL_NOTIFICATION`. Intake address and sales copy = our tester mailbox (acting as the "dealer CRM"). Sender allow-list = the tester address. |
| 2 | Set up the Zoho Mail middleware inbox, the Outgoing Webhook (filter: *From contains* the tester address) and the HMAC secret capture. Mode = SHADOW. |
| 3 | Push one test lead from MG test → confirm **Email 1** (ADF plus readable copy) arrives with the MG Ref. |
| 4 | From the tester mailbox, send **Emails 2–4** below → check the verdicts in `/cron/email-notification-preview` and the logs: ACK, First Action plus Contacted, Outcome. |
| 5 | Negative tests: send Email 3 with the markers removed → UNPARSED alert. Resend Email 2 → NO_CHANGE (dedupe). Use an unknown status → UNMAPPED. Use an unknown sender → rejected. |
| 6 | Switch the test dealer to LIVE → repeat steps 3–4 → confirm MG test CRM shows the Dealer Lead ID, First Action, Contacted, Purchase and Closed Date. |
| 7 | Hand the template to the trusted DealerSocket dealer (screen-share) → fill in the real merge fields → shadow run → live. |

### Email 1: outbound lead (middleware → dealer intake), ADF/XML part

```xml
<?xml version="1.0" encoding="UTF-8"?>
<?adf version="1.0"?>
<adf>
  <prospect status="new">
    <id sequence="1" source="MG Motor AU">4567000009876543</id>
    <requestdate>2026-12-17T10:15:00+11:00</requestdate>
    <vehicle interest="buy" status="new">
      <make>MG</make>
      <model>MG4</model>
      <trim>Excite 51</trim>
      <comments>Powertrain: EV</comments>
    </vehicle>
    <customer>
      <contact>
        <name part="first">Test</name>
        <name part="last">Customer</name>
        <email>tester+customer@example.com</email>
        <phone type="cellphone">0412345678</phone>
        <address><postalcode>2000</postalcode></address>
      </contact>
      <comments>MG Ref: 4567000009876543 | Lead Department: New Vehicles | Nature of Enquiry: Test Drive | Enquiry Status: Not Contacted | Enquiry Outcome: No Outcome | Privacy Opt-In: Yes | Receive Marketing Updates: No | Customer Message: Keen to test drive this weekend | Chat URL: - | Chat Transcript: -</comments>
    </customer>
    <vendor><vendorname>MG TEST DEALER</vendorname></vendor>
    <provider><name>MG Motor Australia Lead Exchange</name></provider>
  </prospect>
</adf>
```

The readable copy carries the same 17 workbook fields as labelled lines, plus `MG Ref`.

### Email 2: dealer notification, lead created (ACK)

```
Subject: MGLX notification - LEAD_CREATED
#MGLX-BEGIN v1#
Event: LEAD_CREATED
MG Dealer ID: 4567000001234567
MG Ref: 4567000009876543
Dealer Lead ID: DS-778812
Customer Email: tester+customer@example.com
Customer Mobile: 0412345678
Lead Status: Not Contacted
Enquiry Outcome:
Event Time: 17/12/2026 10:16
#MGLX-END#
```
Expected: matched by MG_RECORD_ID → ACK, Dealer Lead ID stored, no status change.

### Email 3: dealer notification, record changed (First Action)

```
Subject: MGLX notification - LEAD_UPDATED
#MGLX-BEGIN v1#
Event: LEAD_UPDATED
MG Dealer ID: 4567000001234567
MG Ref: 4567000009876543
Dealer Lead ID: DS-778812
Lead Status: Contacted
Test Drive Date: 18/12/2026
Marketing Opt-in: Yes
Event Time: 17/12/2026 11:02
#MGLX-END#
```
Expected: WOULD_APPLY → Lead Status *Contacted*, First Action = received time, Marketing opt-in = Yes.

### Email 4: dealer notification, outcome set

```
Subject: MGLX notification - OUTCOME_SET
#MGLX-BEGIN v1#
Event: OUTCOME_SET
MG Dealer ID: 4567000001234567
MG Ref: 4567000009876543
Dealer Lead ID: DS-778812
Lead Status: Contacted
Enquiry Outcome: Sold
Event Time: 19/12/2026 15:40
#MGLX-END#
```
Expected: WOULD_APPLY → Enquiry Outcome *Purchase* (via `outcomeMap`), Closed Date stamped.

---

## 5. Build order (once the design is approved)

1. Zoho Mail inbox, Outgoing Webhook route with the HMAC check, and the Zoho Mail payload shape (inbound, shadow).
2. Trial template (`mglx-v1`) in `emailTemplates.js`, marker-block extraction, and the template-changed alert.
3. `emailNotificationAdapter` (ADF and readable outbound) registered as `EMAIL_NOTIFICATION`.
4. Z2 poll in `/cron/fast-recover`, plus daily-report attachment reading.
5. Live apply through the inbound engine, behind the per-dealer `inbound_mode`.
6. Trial (section 4) → DealerSocket screen-share → pilot dealer → roll out to the other DealerSocket dealers
   (the same template, with each dealer's own Dealer ID).

## Sources

- [Zoho Mail: Webhooks (Outgoing Webhook, X-Hook-Signature, payload)](https://www.zoho.com/mail/help/dev-platform/webhook.html)
- [Zoho Mail API: Get Email Content](https://www.zoho.com/mail/help/api/get-email-content.html), [List Emails](https://www.zoho.eu/mail/help/api/get-emails-list.html)
- [ADF 1.0 prospect element schema](https://repository.data2type.de/ADF/v_1.0/html/el.prospect.html), [ADF spec (PDF copy)](https://modalup.com/assets/knowledge_base/adf_spec.pdf), [KBB ADF Usage Guide](https://ldti.syndication.kbb.com/reference/adf_u.html)
- [ADF: the universal format automotive CRMs process leads in](https://sellyautomotive.zendesk.com/hc/en-us/articles/360054112251-XML-ADF-The-universal-format-ALL-automotive-CRM-s-process-leads)
- [Pentana DealerPRO accepts ADF/XML leads by email (LeadSync)](https://leadsync.me/integrations/pentana-dealerpro), [DealerSocket ADF import (integrator page)](https://www.fbautoreplyai.com/integrations/dealersocket)
- [Inbound email API comparison (Mailtrap)](https://mailtrap.io/blog/best-inbound-email-api/)
- [Conversica: DealerSocket integration notes (lead reference ID changes on merge)](https://help.conversica.com/hc/en-us/articles/360049159091-DealerSocket-API-Integration-DCP)
