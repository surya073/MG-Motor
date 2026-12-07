import { useState } from "react";
import { APP_ROLES } from "../../../constants/auth.constants";
import { useAuth } from "../../../contexts/AuthContext";
import { dealerCrmIntegrationService } from "../../../services/api/dealerCrmIntegrationService";

/**
 * DeliveryActions.jsx
 * -----------------------------------------------------------------------
 * Admin actions for a lead's delivery to the dealer (resend / retry), shown
 * when the lead is not delivered.
 */

function DeliveryActions({ lead, onDone }) {
  const { user } = useAuth();
  const [externalLeadId, setExternalLeadId] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);

  const state = String(lead.sync_status || "").toUpperCase();
  const isAdmin = [APP_ROLES.ADMIN, APP_ROLES.SUPER_ADMIN].includes(user?.appRole);
  if (!isAdmin || !["ACK_UNRESOLVED", "RETRY_EXHAUSTED"].includes(state)) return null;

  const run = async (action, done) => {
    setBusy(true);
    setMessage(null);
    try {
      await action();
      setMessage({ tone: "success", text: done });
      // The action itself worked; a failed reload afterwards must not read as an action error.
      Promise.resolve(onDone?.()).catch(() => {});
    } catch (err) {
      setMessage({ tone: "error", text: err?.response?.data?.error || "The action failed. Try again." });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="lead-detail__group lead-detail__delivery-actions">
      <h3>Delivery needs attention</h3>
      {state === "ACK_UNRESOLVED" ? (
        <>
          <p>
            The dealer accepted this lead but returned no lead id, so it is not sent again. Find the lead in
            the dealer's CRM and enter its id to link it.
          </p>
          <div className="lead-detail__delivery-form">
            <input
              type="text"
              value={externalLeadId}
              onChange={(e) => setExternalLeadId(e.target.value)}
              placeholder="Dealer lead id, e.g. lead_01…"
              aria-label="Dealer lead id"
            />
            <button
              type="button"
              className="lead-detail__action-btn lead-detail__action-btn--mail"
              disabled={busy || !externalLeadId.trim()}
              onClick={() =>
                run(
                  () => dealerCrmIntegrationService.linkLead(lead.dealer_code, lead.crm_record_id, externalLeadId.trim()),
                  "Linked to the dealer's lead."
                )
              }
            >
              Link dealer lead id
            </button>
          </div>
        </>
      ) : (
        <>
          <p>Automatic retries for this lead have stopped. Retry the delivery once the cause is fixed.</p>
          <button
            type="button"
            className="lead-detail__action-btn lead-detail__action-btn--mail"
            disabled={busy}
            onClick={() =>
              run(() => dealerCrmIntegrationService.replayLead(lead.dealer_code, lead.crm_record_id), "Delivery retried.")
            }
          >
            Retry delivery
          </button>
        </>
      )}
      {message && (
        <p className={`lead-detail__delivery-message lead-detail__delivery-message--${message.tone}`}>{message.text}</p>
      )}
    </section>
  );
}

/* ----------------------------------------------------------------
   Lead Detail
------------------------------------------------------------------ */

export {
  DeliveryActions,
};
