import { ROUTES } from "../../constants/routes.constants";
import {
  ArrowLeft,
  Plug,
  ShieldCheck,
  ArrowLeftRight,
  ListChecks,
  ScrollText,
  Lock,
  Trash2,
  Info,
  Store,
} from "lucide-react";
import Badge from "../../ui/Badge/Badge";
import Skeleton from "../../ui/Skeleton/Skeleton";
import mgLogo from "../../assets/images/mg-logo-single.png";
import { CRM_TYPE_LABELS } from "./crmConfig/constants";
import { isPushOn, tabStepClass } from "./crmConfig/utils";
import { LogDetailOffcanvas } from "./crmConfig/LogDetailOffcanvas";
import { useDealerCrmConfig } from "./crmConfig/useDealerCrmConfig";
import { LogsTab } from "./crmConfig/LogsTab";
import { StatusMappingsTab } from "./crmConfig/StatusMappingsTab";
import { FieldMappingsTab } from "./crmConfig/FieldMappingsTab";
import { ConnectionTab } from "./crmConfig/ConnectionTab";
import { DealerPicker } from "./crmConfig/DealerPicker";
import { RemoveConnectionDialog } from "./crmConfig/RemoveConnectionDialog";
import { ConnectionDetailsDialog } from "./crmConfig/ConnectionDetailsDialog";
import { PushOnDialog } from "./crmConfig/PushOnDialog";
// Page CSS last, so it wins over the components' own CSS as before the split.
import "./DealerCRMConfig.css";
import "../../ui/Skeleton/Skeleton.css";

/**
 * DealerCRMConfig.jsx
 * -----------------------------------------------------------------------
 * Dealer CRM configuration page (Settings -> Dealer CRM): pick a dealer on the
 * left, then connect its CRM and set field mappings, status mappings and lead
 * push on the right, with the dealer's integration activity log.
 *
 * State and actions live in crmConfig/useDealerCrmConfig.jsx; each tab, the
 * dealer picker and each dialog is its own component in crmConfig/, receiving
 * the hook's result as `crm`. This file lays them out.
 */

export default function DealerCRMConfig() {
  const crm = useDealerCrmConfig();
  const {
    activeLogDetail,
    config,
    configLoading,
    handleConfigChange,
    handlePushToggle,
    handleTabChange,
    isConnectionVerified,
    isExternalCrm,
    isTopConnected,
    isViewUser,
    mappingsLocked,
    navigate,
    openRemoveDialog,
    openWebhookInfo,
    pushBusy,
    pushDialog,
    removeBusy,
    removeDialogOpen,
    selectedDealer,
    setActiveLogDetail,
    stepCompleted,
    tab,
    viewOnlyTitle,
    webhookInfoOpen,
  } = crm;
  return (
    <div className="dealer-crm-config">
      {pushDialog && selectedDealer && <PushOnDialog crm={crm} />}
      {webhookInfoOpen && selectedDealer && <ConnectionDetailsDialog crm={crm} />}
      {removeDialogOpen && selectedDealer && <RemoveConnectionDialog crm={crm} />}
      <button type="button" className="dealer-crm-config__back" onClick={() => navigate(ROUTES.SETTINGS)}>
        <ArrowLeft size={15} />
        Back to Settings
      </button>
      <div className="dealer-crm-config__layout">
        {/* ---------- Left: dealer picker ---------- */}
        <DealerPicker crm={crm} />

        {/* ---------- Right: integration config ---------- */}
        <div className="dealer-crm-config__panel dealer-crm-config__panel--detail">
          {!selectedDealer ? (
            <div className="dealer-crm-config__empty-state">
              <span className="dealer-crm-config__empty-icon">
                <Plug size={26} strokeWidth={1.6} />
              </span>
              <h3>Select a dealer</h3>
              <p>Choose a dealer on the left to set up how it connects to its CRM.</p>
              <ol className="dealer-crm-config__empty-steps">
                <li>Connect the dealer's CRM</li>
                <li>Map fields and statuses</li>
                <li>Watch the activity log</li>
              </ol>
            </div>
          ) : (
            <>
              <div className="dealer-crm-config__detail-header">
                <div className="dealer-crm-config__detail-id">
                  <span className="dealer-crm-config__detail-avatar">
                    <img src={mgLogo} alt="" />
                  </span>
                  <div>
                    <h2>{selectedDealer.dealer_name}</h2>
                    <div className="dealer-crm-config__detail-sub">
                      <span className="dealer-crm-config__detail-code">{selectedDealer.dealer_code}</span>
                      {/* Connected is already shown by the badge; only the next step is spelled out. */}
                      {!configLoading && isExternalCrm && !isConnectionVerified && (
                        <span className="dealer-crm-config__header-note">
                          <ShieldCheck size={13} />
                          Fill in the CRM details, then test the connection to start syncing.
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                {/* NEW: simplified to just Connected / Not Connected —
                    the granular ACTIVE/CONFIGURING/ERROR/etc vocabulary
                    is still visible in the Activity Log per-row, just not
                    duplicated here at the top. */}
                {!configLoading && (
                  <div className="dealer-crm-config__header-mode">
        <div className="dealer-crm-config__mode-toggle" role="radiogroup" aria-label="Integration type">
          <label
            className={`dealer-crm-config__mode-card ${
              config.integration_type === "PORTAL" ? "dealer-crm-config__mode--active" : ""
            }`}
          >
            <input
              type="radio"
              name="integration_type"
              checked={config.integration_type === "PORTAL"}
              onChange={() => handleConfigChange("integration_type", "PORTAL")}
            />
            <span className="dealer-crm-config__mode-icon">
              <Store size={18} />
            </span>
            <span className="dealer-crm-config__mode-text" title="Standard Catalyst portal, no setup needed">
              <strong>Dealer Portal</strong>
              <small>Standard Catalyst portal, no setup needed</small>
            </span>
          </label>
          <label
            className={`dealer-crm-config__mode-card ${
              config.integration_type === "EXTERNAL_CRM" ? "dealer-crm-config__mode--active" : ""
            }`}
          >
            <input
              type="radio"
              name="integration_type"
              checked={config.integration_type === "EXTERNAL_CRM"}
              onChange={() => handleConfigChange("integration_type", "EXTERNAL_CRM")}
            />
            <span className="dealer-crm-config__mode-icon">
              <Plug size={18} />
            </span>
            <span className="dealer-crm-config__mode-text" title="Sync leads with the dealer's own CRM">
              <strong>External CRM</strong>
              <small>Sync leads with the dealer's own CRM</small>
            </span>
          </label>
        </div>
                  </div>
                )}
                <div className="dealer-crm-config__detail-status">
                  {isExternalCrm && (
                    <label
                      className={`dealer-crm-config__push ${!isTopConnected ? "dealer-crm-config__push--disabled" : ""}`}
                      title={
                        isViewUser
                          ? viewOnlyTitle
                          : !isTopConnected
                            ? "Connect the dealer's CRM to use this switch"
                            : "Off: new leads for this dealer are not pushed until you turn it back on"
                      }
                    >
                      <span className="dealer-crm-config__push-label">Push leads</span>
                      <span className="dealer-crm-config__toggle-switch">
                        <input
                          type="checkbox"
                          role="switch"
                          aria-label="Push leads to this dealer"
                          checked={isTopConnected && isPushOn(config.push_enabled)}
                          disabled={!isTopConnected || isViewUser || pushBusy || configLoading}
                          onChange={handlePushToggle}
                        />
                        <span className="dealer-crm-config__toggle-slider" />
                      </span>
                    </label>
                  )}
                  {selectedDealer.region && <Badge tone="info">{selectedDealer.region}</Badge>}
                  {isExternalCrm && <Badge tone="neutral">{CRM_TYPE_LABELS[config.crm_type] || "External CRM"}</Badge>}
                  <Badge tone={isTopConnected ? "active" : "neutral"} fixed>
                    {isTopConnected ? "Connected" : "Not Connected"}
                  </Badge>
                  {!configLoading && config.ROWID && !isViewUser && isExternalCrm && (
                    <button
                      type="button"
                      className="dealer-crm-config__info-icon"
                      onClick={openWebhookInfo}
                      title="Connection details: CRM, webhook URL and secret"
                      aria-label={`Connection details for ${selectedDealer.dealer_name}`}
                    >
                      <Info size={16} />
                    </button>
                  )}
                  {/* Only a saved integration can be removed (it has a ROWID). */}
                  {!configLoading && config.ROWID && !isViewUser && (
                    <button
                      type="button"
                      className="dealer-crm-config__remove-icon"
                      onClick={openRemoveDialog}
                      disabled={removeBusy}
                      title="Delete this dealer's CRM connection"
                      aria-label={`Delete the CRM connection for ${selectedDealer.dealer_name}`}
                    >
                      <Trash2 size={16} />
                    </button>
                  )}
                </div>
              </div>

              <div className="dealer-crm-config__tabs" role="tablist">
                <button
                  className={tabStepClass("connection", tab, stepCompleted)}
                  role="tab"
                  aria-selected={tab === "connection"}
                  onClick={() => handleTabChange("connection")}
                >
                  <ShieldCheck size={14} /> Connection
                </button>
                <button
                  className={tabStepClass("fields", tab, stepCompleted)}
                  role="tab"
                  aria-selected={tab === "fields"}
                  onClick={() => !mappingsLocked && handleTabChange("fields")}
                  disabled={!isExternalCrm}
                  title={mappingsLocked ? "Test the connection successfully first to unlock field mapping" : undefined}
                >
                  {mappingsLocked ? <Lock size={13} /> : <ArrowLeftRight size={14} />} Field Mapping
                </button>
                <button
                  className={tabStepClass("status", tab, stepCompleted)}
                  role="tab"
                  aria-selected={tab === "status"}
                  onClick={() => !mappingsLocked && handleTabChange("status")}
                  disabled={!isExternalCrm}
                  title={mappingsLocked ? "Test the connection successfully first to unlock status mapping" : undefined}
                >
                  {mappingsLocked ? <Lock size={13} /> : <ListChecks size={14} />} Status Mapping
                </button>
                <button
                  className={tabStepClass("logs", tab, stepCompleted)}
                  role="tab"
                  aria-selected={tab === "logs"}
                  onClick={() => handleTabChange("logs")}
                >
                  <ScrollText size={14} /> Activity Log
                </button>
              </div>

              {configLoading ? (
                <div className="dealer-crm-config__skeleton-block" aria-busy="true">
                  {[0, 1, 2].map((i) => (
                    <div className="dealer-crm-config__skeleton-field" key={i}>
                      <Skeleton width={120} height={11} />
                      <Skeleton width="100%" height={40} radius="var(--radius-md)" />
                    </div>
                  ))}
                </div>
              ) : (
                <>
                  {tab === "connection" && <ConnectionTab crm={crm} />}

                  {tab === "fields" && isExternalCrm && <FieldMappingsTab crm={crm} />}

                  {tab === "status" && isExternalCrm && <StatusMappingsTab crm={crm} />}

                  {tab === "logs" && <LogsTab crm={crm} />}
                </>
              )}
            </>
          )}
        </div>
      </div>

      <LogDetailOffcanvas row={activeLogDetail} onClose={() => setActiveLogDetail(null)} />
    </div>
  );
}
