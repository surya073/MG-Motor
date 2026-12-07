import { AlertTriangle, Copy, Eye, EyeOff, Loader2 } from "lucide-react";
import Modal, { ModalCloseButton } from "../../../ui/Modal/Modal";

/**
 * ConnectionDetailsDialog.jsx
 * -----------------------------------------------------------------------
 * Dialog with the webhook URL and signing details the dealer needs to send
 * updates back to MG.
 */

export function ConnectionDetailsDialog({ crm }) {
  const {
    closeWebhookInfo,
    copyText,
    selectedDealer,
    setShowWebhookSecret,
    showWebhookSecret,
    webhookInfo,
    webhookInfoLoading,
  } = crm;
  return (
    <Modal title="Connection details" onClose={closeWebhookInfo} width={600}>
      {webhookInfoLoading || !webhookInfo ? (
        <p className="dealer-crm-config__push-intro">
          <Loader2 size={14} className="spin" /> Loading...
        </p>
      ) : (
        <div className="dealer-crm-config__info-grid">
          <div className="dealer-crm-config__info-label">Dealer</div>
          <div className="dealer-crm-config__info-value">
            <strong>{webhookInfo.dealerName || selectedDealer.dealer_name}</strong> ({webhookInfo.dealerCode})
          </div>

          <div className="dealer-crm-config__info-label">CRM</div>
          <div className="dealer-crm-config__info-value">
            {webhookInfo.crmLabel}
            {webhookInfo.status && <span className="dealer-crm-config__info-muted"> · {webhookInfo.status}</span>}
          </div>

          <div className="dealer-crm-config__info-label">Webhook URL</div>
          <div className="dealer-crm-config__info-value">
            {webhookInfo.webhookUrl ? (
              <div className="dealer-crm-config__info-copy">
                <code>{webhookInfo.webhookUrl}</code>
                <button
                  type="button"
                  className="dealer-crm-config__info-button"
                  onClick={() => copyText(webhookInfo.webhookUrl, "Webhook URL")}
                  title="Copy webhook URL"
                  aria-label="Copy webhook URL"
                >
                  <Copy size={14} />
                </button>
              </div>
            ) : (
              <span className="dealer-crm-config__info-muted">Not available: PUBLIC_FUNCTION_BASE_URL is not set.</span>
            )}
            <span className="dealer-crm-config__info-muted">Method: {webhookInfo.method}</span>
          </div>

          <div className="dealer-crm-config__info-label">Auth header</div>
          <div className="dealer-crm-config__info-value">
            <code>{webhookInfo.header}</code>
          </div>

          <div className="dealer-crm-config__info-label">Webhook secret</div>
          <div className="dealer-crm-config__info-value">
            {webhookInfo.secret ? (
              <div className="dealer-crm-config__info-copy">
                <code>{showWebhookSecret ? webhookInfo.secret : "•".repeat(24)}</code>
                <button
                  type="button"
                  className="dealer-crm-config__info-button"
                  onClick={() => setShowWebhookSecret((v) => !v)}
                  title={showWebhookSecret ? "Hide secret" : "Show secret"}
                  aria-label={showWebhookSecret ? "Hide secret" : "Show secret"}
                >
                  {showWebhookSecret ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
                <button
                  type="button"
                  className="dealer-crm-config__info-button"
                  onClick={() => copyText(webhookInfo.secret, "Webhook secret")}
                  title="Copy webhook secret"
                  aria-label="Copy webhook secret"
                >
                  <Copy size={14} />
                </button>
              </div>
            ) : (
              <span className="dealer-crm-config__info-muted">No shared secret set.</span>
            )}
            {webhookInfo.secretName && <span className="dealer-crm-config__info-muted">Source: {webhookInfo.secretName}</span>}
            {webhookInfo.secret && !webhookInfo.enforced && (
              <span className="dealer-crm-config__info-warning">
                <AlertTriangle size={13} /> Not enforced for this dealer right now.
              </span>
            )}
          </div>

          {webhookInfo.note && <p className="dealer-crm-config__info-note">{webhookInfo.note}</p>}
          <p className="dealer-crm-config__info-note">
            Share the secret with the dealer's CRM provider only through a secure channel (a one-time secret link), never by email.
          </p>
        </div>
      )}
      <div className="dealer-crm-config__push-actions">
        <ModalCloseButton className="dealer-crm-config__button--outline">Close</ModalCloseButton>
      </div>
    </Modal>
  );
}
