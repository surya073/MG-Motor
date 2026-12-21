import { CheckCircle2, Loader2, Lock, Pencil, RefreshCw, ShieldCheck, Trash2 } from "lucide-react";
import Dropdown from "../../../ui/Dropdown/Dropdown";

/**
 * StatusMappingsTab.jsx
 * -----------------------------------------------------------------------
 * The Status mappings tab: MG lead status <-> dealer CRM status pairs, with
 * direction (inbound / outbound only), CRM defaults and the MG status picklist.
 */

export function StatusMappingsTab({ crm }) {
  const {
    addStatusMapping,
    applyAutoPlayDefaultStatusMap,
    applyDealerStudioDefaultStatusMap,
    applyFusionDefaultStatusMap,
    applyVerifiedAu008StatusMap,
    config,
    handleRefreshStatusPicklist,
    handleSaveMappings,
    handleStatusMappingChange,
    handleStatusMappingDirection,
    isAutoPlay,
    isStarAuto,
    isDigitalDealer,
    applyDigitalDealerDefaultStatusMap,
    applyStarAutoDefaultStatusMap,
    isDealerStudio,
    isFusionSd,
    isStatusRowSaved,
    isViewUser,
    mappingsLocked,
    ourStatusLabel,
    picklistRefreshing,
    removeStatusMapping,
    saveButtonContent,
    saveSuccess,
    saving,
    selectedDealer,
    startEditingStatusMapping,
    statusMappings,
    statusOptionsFor,
    viewOnlyTitle,
  } = crm;
  return (
      mappingsLocked ? (
        <div className="dealer-crm-config__locked-state">
          <Lock size={22} strokeWidth={1.5} />
          <p>Test the connection on the Connection tab first — status mapping unlocks once it succeeds.</p>
        </div>
      ) : (
        <div className="dealer-crm-config__mapping-table">
          <p className="dealer-crm-config__mapping-intro">
            Match each MG lifecycle status to the approved dealer value. Saving creates both directions; MG-only states such as Update Pending, Dealer Unavailable and Unattended Alert are intentionally excluded.
          </p>
          <button
            type="button"
            className="dealer-crm-config__button--outline"
            onClick={handleRefreshStatusPicklist}
            disabled={picklistRefreshing || isViewUser}
            title={viewOnlyTitle}
          >
            {picklistRefreshing ? <Loader2 size={14} className="dealer-crm-config__spin" /> : <RefreshCw size={14} />}
            {picklistRefreshing ? "Refreshing…" : "Refresh statuses from CRM"}
          </button>

          {selectedDealer?.dealer_code === "AU008" && config.crm_type === "ZOHO_CRM" && (
            <button
              type="button"
              className="dealer-crm-config__button--outline"
              onClick={applyVerifiedAu008StatusMap}
              disabled={saving || isViewUser}
              title={viewOnlyTitle}
            >
              <ShieldCheck size={14} />
              Load verified AU008 map
            </button>
          )}

          {isDigitalDealer && (
            <button
              type="button"
              className="dealer-crm-config__button--outline"
              onClick={applyDigitalDealerDefaultStatusMap}
              disabled={saving || isViewUser}
              title={viewOnlyTitle}
            >
              <ShieldCheck size={14} />
              Load Digital Dealer default map
            </button>
          )}
          {isStarAuto && (
            <button
              type="button"
              className="dealer-crm-config__button--outline"
              onClick={applyStarAutoDefaultStatusMap}
              disabled={saving || isViewUser}
              title={viewOnlyTitle}
            >
              <ShieldCheck size={14} />
              Load Star Auto default map
            </button>
          )}
          {isAutoPlay && (
            <button
              type="button"
              className="dealer-crm-config__button--outline"
              onClick={applyAutoPlayDefaultStatusMap}
              disabled={saving || isViewUser}
              title={viewOnlyTitle}
            >
              <ShieldCheck size={14} />
              Load AutoPlay default map
            </button>
          )}

          {isDealerStudio && (
            <button
              type="button"
              className="dealer-crm-config__button--outline"
              onClick={applyDealerStudioDefaultStatusMap}
              disabled={saving || isViewUser}
              title={viewOnlyTitle}
            >
              <ShieldCheck size={14} />
              Load Dealer Studio default map
            </button>
          )}
          {isFusionSd && (
            <button
              type="button"
              className="dealer-crm-config__button--outline"
              onClick={applyFusionDefaultStatusMap}
              disabled={saving || isViewUser}
              title={viewOnlyTitle}
            >
              <ShieldCheck size={14} />
              Load Fusion default map
            </button>
          )}

          {statusMappings.some((mapping, index) => !isStatusRowSaved(mapping, index)) && (
            <div className="dealer-crm-config__mapping-header dealer-crm-config__mapping-header--status">
              <span>MG status</span>
              <span />
              <span>Dealer value</span>
              <span className="dealer-crm-config__mapping-header-center">Inbound only</span>
              <span className="dealer-crm-config__mapping-header-center">Outbound only</span>
              <span />
            </div>
          )}

          {statusMappings.map((mapping, index) => {
            if (isStatusRowSaved(mapping, index)) {
              return (
                <div
                  className="dealer-crm-config__mapping-row dealer-crm-config__mapping-row--saved"
                  key={index}
                >
                  <div className="dealer-crm-config__mapping-saved-label">
                    <CheckCircle2 size={15} className="dealer-crm-config__mapping-check" />
                    <span className="dealer-crm-config__mapping-saved-text">
                      {mapping.inbound_only ? (
                        <>
                          {ourStatusLabel(mapping.source_status)}
                          <span className="dealer-crm-config__mapping-arrow-inline">←</span>
                          {mapping.target_status}
                          <span className="dealer-crm-config__mapping-arrow-inline">(inbound only)</span>
                        </>
                      ) : mapping.outbound_only ? (
                        <>
                          {ourStatusLabel(mapping.source_status)}
                          <span className="dealer-crm-config__mapping-arrow-inline">→</span>
                          {mapping.target_status}
                          <span className="dealer-crm-config__mapping-arrow-inline">(outbound only)</span>
                        </>
                      ) : (
                        <>
                          {ourStatusLabel(mapping.source_status)}
                          <span className="dealer-crm-config__mapping-arrow-inline">↔</span>
                          {mapping.target_status}
                        </>
                      )}
                    </span>
                  </div>
                  <div className="dealer-crm-config__mapping-row-actions">
                    <button
                      type="button"
                      className="dealer-crm-config__icon-button"
                      onClick={() => startEditingStatusMapping(index)}
                      aria-label="Edit status mapping"
                      disabled={isViewUser}
                      title={viewOnlyTitle}
                    >
                      <Pencil size={14} />
                    </button>
                    <button
                      type="button"
                      className="dealer-crm-config__icon-button dealer-crm-config__icon-button--danger"
                      onClick={() => removeStatusMapping(index)}
                      aria-label="Delete status mapping"
                      disabled={isViewUser}
                      title={viewOnlyTitle}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              );
            }
            return (
              <div className="dealer-crm-config__mapping-row dealer-crm-config__mapping-row--status" key={index}>
                <Dropdown
                  ariaLabel="Our status"
                  value={mapping.source_status}
                  onChange={(v) => handleStatusMappingChange(index, "source_status", v)}
                  options={[{ value: "", label: "Select status…" }, ...statusOptionsFor(mapping.source_status)]}
                />
                <span className="dealer-crm-config__mapping-arrow">→</span>
                <input
                  value={mapping.target_status}
                  onChange={(e) => handleStatusMappingChange(index, "target_status", e.target.value)}
                  placeholder="e.g. OPEN, IN_PROGRESS, HOT…"
                />
                <label
                  className="dealer-crm-config__toggle-switch dealer-crm-config__toggle-switch--compact"
                  title="Accept this dealer status coming in, but never send our status out as it"
                >
                  <input
                    type="checkbox"
                    aria-label="Inbound only"
                    checked={Boolean(mapping.inbound_only)}
                    onChange={(e) => handleStatusMappingDirection(index, "inbound_only", e.target.checked)}
                    disabled={isViewUser}
                  />
                  <span className="dealer-crm-config__toggle-slider" />
                </label>
                <label
                  className="dealer-crm-config__toggle-switch dealer-crm-config__toggle-switch--compact"
                  title="Send our status out as this dealer status, but never map it back to ours (lets several of our statuses share one dealer status)"
                >
                  <input
                    type="checkbox"
                    aria-label="Outbound only"
                    checked={Boolean(mapping.outbound_only)}
                    onChange={(e) => handleStatusMappingDirection(index, "outbound_only", e.target.checked)}
                    disabled={isViewUser}
                  />
                  <span className="dealer-crm-config__toggle-slider" />
                </label>
                <button
                  type="button"
                  className="dealer-crm-config__icon-button dealer-crm-config__icon-button--danger"
                  onClick={() => removeStatusMapping(index)}
                  aria-label="Remove mapping"
                  disabled={isViewUser}
                  title={viewOnlyTitle}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            );
          })}
          <button
            type="button"
            className="dealer-crm-config__add-mapping"
            onClick={addStatusMapping}
            disabled={isViewUser}
            title={viewOnlyTitle}
          >
            + Add another status
          </button>

          <div className="dealer-crm-config__actions">
            <button
              type="button"
              className={`dealer-crm-config__button--primary ${
                saveSuccess ? "dealer-crm-config__button--success" : ""
              }`}
              onClick={handleSaveMappings}
              disabled={saving || isViewUser}
              title={viewOnlyTitle}
            >
              {saveButtonContent("Save Status Mapping")}
            </button>
          </div>
        </div>
      )
  );
}
