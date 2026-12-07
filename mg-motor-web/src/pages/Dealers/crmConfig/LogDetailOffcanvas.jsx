import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  Clock,
  Globe,
  Hash,
  XCircle,
} from "lucide-react";
import Badge from "../../../ui/Badge/Badge";
import CloseButton from "../../../ui/CloseButton/CloseButton";
import PathBadge from "../../../ui/PathBadge/PathBadge";
import { classifyDealerLog } from "./dealerLogs";

/**
 * LogDetailOffcanvas.jsx
 * -----------------------------------------------------------------------
 * Side panel with the full detail of one integration log row.
 */

function LogDetailOffcanvas({ row, onClose }) {
  if (!row) return null;
  const scenario = classifyDealerLog(row);

  return (
    <div className="dealer-crm-config__offcanvas-overlay" onClick={onClose}>
      <div className="dealer-crm-config__offcanvas" onClick={(e) => e.stopPropagation()}>
        <div className="dealer-crm-config__offcanvas-header">
          <h4>Activity Detail</h4>
          <CloseButton onClick={onClose} label="Close details" />
        </div>

        <div className="dealer-crm-config__offcanvas-body">
          <div className="dealer-crm-config__offcanvas-scenario">
            {scenario.special ? (
              <Badge tone={scenario.tone} fixed>
                {scenario.label}
              </Badge>
            ) : (
              <>
                <PathBadge path={scenario.path} number={scenario.number} />
                <p className="dealer-crm-config__offcanvas-scenario-label">{scenario.label}</p>
              </>
            )}
          </div>

          <div className="dealer-crm-config__offcanvas-row">
            <Clock size={14} />
            <span>Time</span>
            <strong>{row.created_at || "—"}</strong>
          </div>
          <div className="dealer-crm-config__offcanvas-row">
            <ArrowLeftRight size={14} />
            <span>Direction</span>
            <strong>{row.direction || "—"}</strong>
          </div>
          <div className="dealer-crm-config__offcanvas-row">
            <Hash size={14} />
            <span>Operation</span>
            <strong>{row.operation || "—"}</strong>
          </div>
          <div className="dealer-crm-config__offcanvas-row">
            <Hash size={14} />
            <span>Zoho Lead</span>
            <strong>{row.zoho_lead_id || "—"}</strong>
          </div>
          <div className="dealer-crm-config__offcanvas-row">
            <Globe size={14} />
            <span>External Lead</span>
            <strong>{row.external_lead_id || "—"}</strong>
          </div>
          <div className="dealer-crm-config__offcanvas-row">
            {row.status === "SUCCESS" ? (
              <CheckCircle2 size={14} />
            ) : row.status === "SKIPPED" ? (
              <AlertTriangle size={14} />
            ) : (
              <XCircle size={14} />
            )}
            <span>Status</span>
            <strong>{row.status || "—"}</strong>
          </div>
          <div className="dealer-crm-config__offcanvas-row">
            <Hash size={14} />
            <span>HTTP Status</span>
            <strong>{row.http_status || "—"}</strong>
          </div>

          {(row.status === "FAILED" || row.status === "SKIPPED") && (
            <div className="dealer-crm-config__offcanvas-error">
              <AlertTriangle size={14} />
              <span>{row.error_message || "Unknown error"}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export {
  LogDetailOffcanvas,
};
