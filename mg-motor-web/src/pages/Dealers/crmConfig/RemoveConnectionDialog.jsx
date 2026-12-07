import { Trash2 } from "lucide-react";
import Modal from "../../../ui/Modal/Modal";
import { CRM_TYPE_LABELS } from "./constants";

/**
 * RemoveConnectionDialog.jsx
 * -----------------------------------------------------------------------
 * Confirmation dialog for deleting a dealer's CRM connection.
 */

export function RemoveConnectionDialog({ crm }) {
  const {
    config,
    confirmRemoveConnection,
    removeBusy,
    selectedDealer,
    setRemoveDialogOpen,
  } = crm;
  return (
    <Modal
      title={`Delete the CRM connection for ${selectedDealer.dealer_name}?`}
      onClose={() => !removeBusy && setRemoveDialogOpen(false)}
      width={520}
    >
      <p className="dealer-crm-config__push-intro">
        This deletes the {CRM_TYPE_LABELS[config.crm_type] || "CRM"} connection for{" "}
        <strong>{selectedDealer.dealer_name} ({selectedDealer.dealer_code})</strong>, including its field mappings,
        status mappings and saved credentials. The dealer goes back to <strong>Not Connected</strong>. It can't be undone.
      </p>
      <p className="dealer-crm-config__push-intro">
        The activity log is kept. A dealer that has already been sent leads can't be removed; turn "Push leads" off instead.
      </p>
      <div className="dealer-crm-config__push-actions">
        <button type="button" className="dealer-crm-config__button--outline" disabled={removeBusy} onClick={() => setRemoveDialogOpen(false)}>
          Cancel
        </button>
        <button
          type="button"
          className="dealer-crm-config__button--danger"
          disabled={removeBusy}
          onClick={confirmRemoveConnection}
        >
          <Trash2 size={14} />
          {removeBusy ? "Deleting..." : "Delete"}
        </button>
      </div>
    </Modal>
  );
}
