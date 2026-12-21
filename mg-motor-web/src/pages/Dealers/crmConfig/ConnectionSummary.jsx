import { useState } from "react";
import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  Copy,
  Lock,
  Pencil,
  Plug,
  Store,
} from "lucide-react";
import { AUTH_TYPES, CRM_LABELS_FULL, OWN_AUTH_TYPES, STAR_AUTO_UPDATE_PATH, DIGITAL_DEALER_UPDATE_PATH } from "./constants";

/**
 * ConnectionSummary.jsx
 * -----------------------------------------------------------------------
 * Read-only summary of a dealer's saved CRM connection (endpoints, auth,
 * webhook, stored secrets), with an Edit button for users who may change it.
 */

function NotSet() {
  return <span className="dcc-sum__notset">Not set</span>;
}

function CopyValue({ text }) {
  const [copied, setCopied] = useState(false);
  if (!text) return <NotSet />;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(String(text));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked: the value is still selectable */
    }
  };
  return (
    <span className="dcc-sum__code-wrap">
      <code className="dcc-sum__code">{text}</code>
      <button type="button" className="dcc-sum__copy" onClick={copy} title={copied ? "Copied" : "Copy"} aria-label="Copy value">
        {copied ? <CheckCircle2 size={13} /> : <Copy size={13} />}
      </button>
    </span>
  );
}

function Encrypted({ saved }) {
  return saved ? (
    <span className="dcc-sum__chip dcc-sum__chip--ok">
      <Lock size={12} /> Encrypted
    </span>
  ) : (
    <span className="dcc-sum__chip dcc-sum__chip--warn">
      <AlertTriangle size={12} /> Not saved
    </span>
  );
}

function Endpoint({ method, path }) {
  if (!path) return <NotSet />;
  const verb = String(method || "POST").toUpperCase();
  return (
    <span className="dcc-sum__code-wrap">
      <span className={`dcc-sum__method dcc-sum__method--${verb.toLowerCase()}`}>{verb}</span>
      <code className="dcc-sum__code">{path}</code>
    </span>
  );
}

function SumRow({ label, children, stack = false }) {
  return (
    <div className={`dcc-sum__row${stack ? " dcc-sum__row--stack" : ""}`}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function SumSection({ icon: Icon, title, children }) {
  return (
    <section className="dcc-sum__card">
      <header className="dcc-sum__card-head">
        <span className="dcc-sum__card-icon">
          <Icon size={15} />
        </span>
        <h5>{title}</h5>
      </header>
      <dl className="dcc-sum__rows">{children}</dl>
    </section>
  );
}

/**
 * Read-only view of a saved, connected integration (Connection tab). The Edit
 * button switches to the editable form. Secrets are never shown: only whether
 * one is saved.
 */
function ConnectionSummary({ config, hasStoredCredential, hasWebhookSigningSecret, canEdit, onEdit }) {
  const type = config.crm_type;
  const authLabel = AUTH_TYPES.find((a) => a.value === config.auth_type)?.label;
  const text = (value) => (value === undefined || value === null || value === "" ? <NotSet /> : value);
  return (
    <div className="dcc-sum">
      <div className="dcc-sum__hero">
        <span className="dcc-sum__hero-icon">
          <CheckCircle2 size={20} />
        </span>
        <div className="dcc-sum__hero-text">
          <h4>{CRM_LABELS_FULL[type] || type} connection</h4>
          <p>
            <span className="dcc-sum__dot" /> Saved and connected
            {config.last_tested_at && <span className="dcc-sum__muted"> · last tested {config.last_tested_at}</span>}
          </p>
        </div>
        {canEdit && (
          <button type="button" className="dcc-sum__edit" onClick={onEdit} title="Edit the connection" aria-label="Edit the connection">
            <Pencil size={14} />
            Edit
          </button>
        )}
      </div>

      <div className="dcc-sum__grid">
        <SumSection icon={Plug} title="CRM details">
          <SumRow label="CRM">{CRM_LABELS_FULL[type] || type}</SumRow>
          <SumRow label="CRM name">{text(config.crm_name)}</SumRow>
          <SumRow label="Base URL" stack>
            <CopyValue text={config.base_url} />
          </SumRow>
          {type === "ZOHO_CRM" && (
            <SumRow label="Accounts domain" stack>
              <CopyValue text={config.oauth_accounts_domain} />
            </SumRow>
          )}
          {!OWN_AUTH_TYPES.includes(type) && <SumRow label="Authentication">{text(authLabel)}</SumRow>}
        </SumSection>

        <SumSection icon={Lock} title="Credentials">
          {type === "ZOHO_CRM" && (
            <SumRow label="Client ID, secret, refresh token">
              <Encrypted saved={hasStoredCredential} />
            </SumRow>
          )}
          {type === "FUSION_SD" && (
            <>
              <SumRow label="Access key / Secret key">
                <Encrypted saved={hasStoredCredential} />
              </SumRow>
              <SumRow label="Webhook signing secret">
                <Encrypted saved={hasWebhookSigningSecret} />
              </SumRow>
            </>
          )}
          {type === "DEALER_STUDIO" && (
            <>
              <SumRow label="API key">
                <Encrypted saved={hasStoredCredential} />
              </SumRow>
              <SumRow label="Webhook signing secret">
                <Encrypted saved={hasWebhookSigningSecret} />
              </SumRow>
            </>
          )}
          {(type === "AUTOPLAY" || type === "INDIQATOR") && (
            <SumRow label="Client ID / Client Secret">
              <Encrypted saved={hasStoredCredential} />
            </SumRow>
          )}
          {!OWN_AUTH_TYPES.includes(type) && (
            <SumRow label={authLabel || "Credential"}>
              <Encrypted saved={hasStoredCredential} />
            </SumRow>
          )}
        </SumSection>

        {type === "DEALER_STUDIO" && (
          <SumSection icon={Store} title="Dealer Studio account">
            <SumRow label="Dealership slug">
              <CopyValue text={config.dealership_slug} />
            </SumRow>
            <SumRow label="Location ID">
              <CopyValue text={config.dealership_location_id} />
            </SumRow>
          </SumSection>
        )}

        {type === "AUTOPLAY" && (
          <SumSection icon={Store} title="AutoPlay account">
            <SumRow label="Dealer ID">
              <CopyValue text={config.autoplay_dealer_id} />
            </SumRow>
            <SumRow label="Yard ID">
              <CopyValue text={config.autoplay_yard_id} />
            </SumRow>
            <SumRow label="Source ID">
              <CopyValue text={config.autoplay_source_id} />
            </SumRow>
            <SumRow label="Test Drive campaign ID">
              <CopyValue text={config.autoplay_campaign_id} />
            </SumRow>
          </SumSection>
        )}

        {type === "INDIQATOR" && (
          <SumSection icon={Store} title="Indiqator account">
            <SumRow label="Department ID">
              <CopyValue text={config.indiqator_department_id} />
            </SumRow>
          </SumSection>
        )}

        <SumSection icon={ArrowLeftRight} title="Lead endpoints">
          <SumRow label="Create lead" stack>
            <Endpoint method={config.http_method} path={config.create_lead_endpoint} />
          </SumRow>
          <SumRow label="Update lead" stack>
            <Endpoint method={config.update_http_method} path={config.crm_type === "STAR_AUTO" ? STAR_AUTO_UPDATE_PATH : config.crm_type === "DIGITAL_DEALER" ? DIGITAL_DEALER_UPDATE_PATH : config.update_lead_endpoint} />
          </SumRow>
          <SumRow label="Updates from dealer CRM">
            {config.webhook_enabled ? (
              <span className="dcc-sum__chip dcc-sum__chip--ok">
                <span className="dcc-sum__dot" /> On
              </span>
            ) : (
              <span className="dcc-sum__chip">Off</span>
            )}
          </SumRow>
        </SumSection>
      </div>
    </div>
  );
}

export {
  NotSet,
  CopyValue,
  Encrypted,
  Endpoint,
  SumRow,
  SumSection,
  ConnectionSummary,
};
