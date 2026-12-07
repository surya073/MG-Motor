import Modal from "../../../ui/Modal/Modal";
import { formatQueuedDate } from "./utils";

/**
 * PushOnDialog.jsx
 * -----------------------------------------------------------------------
 * Dialog shown when lead push is turned back on: choose whether to send the
 * leads queued while it was off, or skip them.
 */

export function PushOnDialog({ crm }) {
  const {
    confirmPushOn,
    pushBusy,
    pushChoice,
    pushDialog,
    selectedDealer,
    setPushChoice,
    setPushDialog,
  } = crm;
  return (
    <Modal title={`Turn on lead push for ${selectedDealer.dealer_name}`} onClose={() => !pushBusy && setPushDialog(null)} width={520}>
      <p className="dealer-crm-config__push-intro">
        <strong>{pushDialog.count}</strong> new {pushDialog.count === 1 ? "lead" : "leads"} came in while push was off
        {formatQueuedDate(pushDialog.oldest_created_at) ? ` (the oldest on ${formatQueuedDate(pushDialog.oldest_created_at)})` : ""}.
        What should happen to {pushDialog.count === 1 ? "it" : "them"}?
      </p>
      <label className={`dealer-crm-config__push-option ${pushChoice === "push" ? "dealer-crm-config__push-option--on" : ""}`}>
        <input type="radio" name="push-choice" checked={pushChoice === "push"} onChange={() => setPushChoice("push")} />
        <span>
          <strong>Push {pushDialog.count === 1 ? "this lead" : `these ${pushDialog.count} leads`} now</strong>
          <small>Send the queued leads to the dealer's CRM, then continue with new leads.</small>
        </span>
      </label>
      <label className={`dealer-crm-config__push-option ${pushChoice === "skip" ? "dealer-crm-config__push-option--on" : ""}`}>
        <input type="radio" name="push-choice" checked={pushChoice === "skip"} onChange={() => setPushChoice("skip")} />
        <span>
          <strong>Don't push {pushDialog.count === 1 ? "it" : "them"}, start from now</strong>
          <small>The queued leads are never sent. Only leads created from this moment onward go out.</small>
        </span>
      </label>
      {pushDialog.sample?.length > 0 && (
        <p className="dealer-crm-config__push-sample">
          Queued: {pushDialog.sample.map((lead) => lead.customer_name || lead.crm_record_id).join(", ")}
          {pushDialog.count > pushDialog.sample.length ? `, and ${pushDialog.count - pushDialog.sample.length} more` : ""}
        </p>
      )}
      <div className="dealer-crm-config__push-actions">
        <button type="button" className="dealer-crm-config__button--outline" disabled={pushBusy} onClick={() => setPushDialog(null)}>
          Cancel
        </button>
        <button type="button" className="dealer-crm-config__button--primary" disabled={pushBusy} onClick={confirmPushOn}>
          {pushBusy ? "Working..." : "Turn on"}
        </button>
      </div>
    </Modal>
  );
}
