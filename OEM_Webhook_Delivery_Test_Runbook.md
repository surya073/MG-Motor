# OEM webhook delivery test: runbook

> **Update, 15 Dec 2026:** not needed for now. Zoho has delivered to MG AU's `crm-notify` URL on channel `1795050009311` since 14 Dec 2026, 21:00:39 AEDT (see `OEM_Webhook_Delivery_Status_2026-11-19.md`). Keep this runbook in case delivery stops again. The catch-up sweep `/cron/sync-modified-leads` now runs hourly at :07, not every 10 minutes.

**Goal:** find out whether Zoho will deliver OEM CRM notifications to *any* address for this user, and whether the problem is MG AU's `*.catalystserverless.com.au` URL. About 20–30 minutes. Read-only for MG data. It creates two **temporary** watch channels and deletes them at the end.

**Why:** on 18 Nov, 08:17–08:57 IST, Zoho made 50 deliveries to the trial's India URL (`*.catalystserverless.in`, sender `101.97.36.36`), while MG AU's channel `1794963606585` was live for the same user and the same events. MG AU's access logs show no Zoho call, ever, from 16 Nov to now.

**Rules**
- **Do not touch the live channel `1795050009311`.** The test channels use different notify URLs, so MG AU's renewal ignores them (it only manages channels with its own notify URL).
- Use **throwaway tokens** in the test channels, never `ZOHO_WEBHOOK_TOKEN` or a value derived from it.
- Don't paste the refresh token, client secret or access token into chat, tickets or docs.

---

## 0. Prepare

1. **A catcher URL.** Open https://webhook.site and copy your unique URL (`https://webhook.site/<uuid>`). The notification body contains only the channel ID, module, operation, record IDs and our throwaway token, with no customer data. Any HTTPS endpoint you control that answers 200 also works, as long as it is **not** on `catalystserverless.com.au`.
2. **OEM OAuth credentials.** In Catalyst Console → MG-motors-au → Functions → `mg_motors_au_function` → Environment variables, copy `ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET` and `ZOHO_REFRESH_TOKEN` into your shell:

   ```bash
   export ZCID='...'  ZCSECRET='...'  ZREFRESH='...'
   export API='https://www.zohoapis.com.au'
   export CATCHER='https://webhook.site/<uuid>'
   export MGAU='https://mg-motors-au-7007717417.development.catalystserverless.com.au/server/mg_motors_au_function/webhooks/crm-notify'
   ```

3. **Get an access token.** It lasts 1 hour.

   ```bash
   export AT=$(curl -s -X POST "https://accounts.zoho.com.au/oauth/v2/token" \
     --data-urlencode "refresh_token=$ZREFRESH" --data-urlencode "client_id=$ZCID" \
     --data-urlencode "client_secret=$ZCSECRET" --data-urlencode "grant_type=refresh_token" \
     | python3 -c 'import sys,json; print(json.load(sys.stdin)["access_token"])')
   echo ${#AT}   # should print a length of about 70; never echo the token itself
   ```

## 1. Create two test channels (1-hour expiry)

| Channel | Notify URL | Tests |
|---|---|---|
| **A** | webhook.site catcher | Does Zoho deliver to a non-Catalyst-AU address? |
| **B** | MG AU's own `crm-notify` URL, but a **new** channel ID | Is the problem the old channel, or the AU address? |

```bash
EXP=$(TZ=Australia/Sydney date -v+1H '+%Y-%m-%dT%H:%M:%S+11:00')   # macOS; on Linux use: date -d '+1 hour' ...
A_ID=$(date +%s000); sleep 1; B_ID=$(date +%s000)
echo "A=$A_ID B=$B_ID expiry=$EXP"   # write these down

curl -s -X POST "$API/crm/v8/actions/watch" \
  -H "Authorization: Zoho-oauthtoken $AT" -H 'Content-Type: application/json' \
  -d "{\"watch\":[
        {\"channel_id\":$A_ID,\"events\":[\"Leads.edit\"],\"channel_expiry\":\"$EXP\",\"token\":\"test-a-$A_ID\",\"notify_url\":\"$CATCHER\"},
        {\"channel_id\":$B_ID,\"events\":[\"Leads.edit\"],\"channel_expiry\":\"$EXP\",\"token\":\"test-b-$B_ID\",\"notify_url\":\"$MGAU\"}
      ]}"
```

Expected: both entries show `"status":"success"`.

**Read them back:**

```bash
curl -s "$API/crm/v8/actions/watch?channel_id=$A_ID" -H "Authorization: Zoho-oauthtoken $AT"
curl -s "$API/crm/v8/actions/watch?channel_id=$B_ID" -H "Authorization: Zoho-oauthtoken $AT"
```

Check that `notify_url` and `channel_expiry` are what you sent.

## 2. Trigger an edit

1. Log in to the OEM CRM **in the browser as a user other than the integration/API user** (`Created_By` 44707000039005319 is the API user).
2. Open test lead **44707000061857416** (Fusion Test Dealer 568026) and change a harmless field, such as Description. Save. Note the time.
3. Wait **3 minutes**. Repeat once with a second small edit.

## 3. Check where it arrived

- **A:** check the webhook.site page for a POST with `"channel_id":<A_ID>`.
- **B:** Catalyst Console → MG-motors-au → Logs → **Access**, filter `crm-notify`, since the edit time. Look for a POST from **`101.97.36.36`** (Zoho's sender). Expect **status 401**, because the test token is deliberately not MG AU's token. That is fine: we only need to see the request arrive. The application log also shows `{"event":"crm_notify","outcome":"rejected","channelId":"<B_ID>",...}`.

## 4. Read the result

| A (catcher) | B (MG AU URL) | Meaning | Fix |
|---|---|---|---|
| ✅ received | ✅ received (401) | Zoho reaches MG AU; the **old channel** `1795050009311` is faulty | Delete `1795050009311` and run OEM renewal from the admin page to create a fresh one |
| ✅ received | ❌ nothing | Zoho won't deliver to `*.catalystserverless.com.au` | Custom domain on MG AU (preferred), workflow webhook, or relay; see section 6 |
| ❌ nothing | ❌ nothing | Delivery for this user/org is stopped on Zoho's side | Zoho support ticket (section 7); repeat the test with the edit made in the UI by a third user, to rule out an event-eligibility rule |
| ❌ nothing | ✅ received | Unlikely; repeat once | |

## 5. Clean up (always)

```bash
curl -s -X DELETE "$API/crm/v8/actions/watch?channel_ids=$A_ID,$B_ID" -H "Authorization: Zoho-oauthtoken $AT"
curl -s "$API/crm/v8/actions/watch?channel_id=1795050009311" -H "Authorization: Zoho-oauthtoken $AT"   # still present and unchanged
unset AT ZREFRESH ZCSECRET ZCID
```

The channels expire in an hour anyway; deleting them just keeps things tidy.

## 6. If the AU address is the problem: fixes

1. **Custom domain (preferred).** Catalyst Console → MG-motors-au → Domain Mapping. Map a domain such as `leads.mgmotor.com.au` (MG IT adds the DNS record). Then:
   - Repeat this test with channel B pointing at `https://leads.mgmotor.com.au/server/mg_motors_au_function/webhooks/crm-notify`. If it arrives, continue:
   - Set `PUBLIC_FUNCTION_BASE_URL` to the custom domain base. Run the OEM renewal: it creates a channel for the new URL. Delete `1795050009311` once the new one is confirmed. Update the dealer webhook URLs only if those are moving too.
2. **Zoho CRM workflow webhook.** OEM CRM → Setup → Workflow Rules → Leads, on create/edit → Webhook POST to MG AU's `crm-notify` URL, body type JSON:
   `{"token":"<the derived watch token>","module":"Leads","operation":"update","ids":["${Leads.Lead Id}"]}`
   Without `module: "Leads"` the route returns 202 and ignores the call. This counts against the org's daily webhook limit.
3. **Relay (stopgap only).** A minimal forwarder outside Catalyst AU that passes the body to MG AU unchanged. It is one more component to own.

**Meanwhile:** reducing the `/cron/sync-modified-leads` interval (cron `oem_lead_catchup`, hourly at :07 since 15 Dec 2026) to 2–3 minutes shortens the delay, at the cost of some extra API calls.

## 7. If Zoho is the problem: ticket text

> Org 44707000000000037 (AU DC). Watch notifications were delivered to our endpoint on `*.catalystserverless.in` until 18 Nov 2026 09:57 IST. Channels for the same OAuth user pointing to `https://mg-motors-au-7007717417.development.catalystserverless.com.au/server/mg_motors_au_function/webhooks/crm-notify` (for example `1794963606585`, live on 18 Nov while the India endpoint was receiving, and `1795050009311`) have never received a delivery attempt. Test channels `<A_ID>` / `<B_ID>` created <date/time> also received nothing after UI edits to Leads record 44707000061857416. Was a notification attempted for these channels, and what error was recorded? Is delivery to `catalystserverless.com.au` blocked, or are notifications disabled for this user or org?

**Send back to Vaibhav:** the two channel IDs, the edit times, and which row of the table in section 4 matched, with screenshots of webhook.site and the access log.
