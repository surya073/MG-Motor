import { CheckCircle2, Lock, Pencil, ShieldCheck, Trash2 } from "lucide-react";
import Dropdown from "../../../ui/Dropdown/Dropdown";
import { OUR_FIELD_OPTIONS } from "./constants";

/**
 * FieldMappingsTab.jsx
 * -----------------------------------------------------------------------
 * The Field mappings tab: MG lead fields -> dealer CRM fields, with each CRM's
 * default map.
 */

export function FieldMappingsTab({ crm }) {
  const {
    addFieldMapping,
    applyAutoPlayDefaultFieldMap,
    applyIndiqatorDefaultFieldMap,
    applyDealerStudioDefaultFieldMap,
    applyFusionDefaultFieldMap,
    fieldMappings,
    handleFieldMappingChange,
    handleSaveMappings,
    isAutoPlay,
    isIndiqator,
    isStarAuto,
    isDigitalDealer,
    applyDigitalDealerDefaultFieldMap,
    applyStarAutoDefaultFieldMap,
    isDealerStudio,
    isFieldRowSaved,
    isFusionSd,
    isViewUser,
    mappingsLocked,
    ourFieldLabel,
    removeFieldMapping,
    saveButtonContent,
    saveSuccess,
    saving,
    startEditingFieldMapping,
    viewOnlyTitle,
  } = crm;
  return (
      mappingsLocked ? (
        <div className="dealer-crm-config__locked-state">
          <Lock size={22} strokeWidth={1.5} />
          <p>Test the connection on the Connection tab first — field mapping unlocks once it succeeds.</p>
        </div>
      ) : (
        <div className="dealer-crm-config__mapping-table">
          <p className="dealer-crm-config__mapping-intro">
            Tell us which field in the dealer's CRM matches each of our fields, so lead details line up
            correctly on both sides.
          </p>
          {isDealerStudio && (
            <button
              type="button"
              className="dealer-crm-config__button--outline"
              onClick={applyDealerStudioDefaultFieldMap}
              disabled={saving || isViewUser}
              title={viewOnlyTitle}
            >
              <ShieldCheck size={14} />
              Load Dealer Studio default map
            </button>
          )}
          {isDigitalDealer && (
            <button
              type="button"
              className="dealer-crm-config__button--outline"
              onClick={applyDigitalDealerDefaultFieldMap}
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
              onClick={applyStarAutoDefaultFieldMap}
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
              onClick={applyAutoPlayDefaultFieldMap}
              disabled={saving || isViewUser}
              title={viewOnlyTitle}
            >
              <ShieldCheck size={14} />
              Load AutoPlay default map
            </button>
          )}
          {isIndiqator && (
            <button
              type="button"
              className="dealer-crm-config__button--outline"
              onClick={applyIndiqatorDefaultFieldMap}
              disabled={saving || isViewUser}
              title={viewOnlyTitle}
            >
              <ShieldCheck size={14} />
              Load Indiqator default map
            </button>
          )}
          {isFusionSd && (
            <button
              type="button"
              className="dealer-crm-config__button--outline"
              onClick={applyFusionDefaultFieldMap}
              disabled={saving || isViewUser}
              title={viewOnlyTitle}
            >
              <ShieldCheck size={14} />
              Load Fusion default map
            </button>
          )}
          <div className="dealer-crm-config__mapping-header">
            <span>Our Field</span>
            <span />
            <span>Dealer CRM Field</span>
            <span>Required</span>
            <span />
          </div>
          {fieldMappings.map((mapping, index) => {
            if (isFieldRowSaved(mapping, index)) {
              return (
                <div
                  className="dealer-crm-config__mapping-row dealer-crm-config__mapping-row--saved"
                  key={index}
                >
                  <div className="dealer-crm-config__mapping-saved-label">
                    <CheckCircle2 size={15} className="dealer-crm-config__mapping-check" />
                    <span className="dealer-crm-config__mapping-saved-text">
                      {ourFieldLabel(mapping.source_field)}
                      <span className="dealer-crm-config__mapping-arrow-inline">→</span>
                      {mapping.target_field}
                    </span>
                  </div>
                  <label className="dealer-crm-config__toggle-switch dealer-crm-config__toggle-switch--compact">
                    <input
                      type="checkbox"
                      checked={mapping.required}
                      onChange={(e) => handleFieldMappingChange(index, "required", e.target.checked)}
                    />
                    <span className="dealer-crm-config__toggle-slider" />
                  </label>
                  <div className="dealer-crm-config__mapping-row-actions">
                    <button
                      type="button"
                      className="dealer-crm-config__icon-button"
                      onClick={() => startEditingFieldMapping(index)}
                      aria-label="Edit mapping"
                      disabled={isViewUser}
                      title={viewOnlyTitle}
                    >
                      <Pencil size={14} />
                    </button>
                    <button
                      type="button"
                      className="dealer-crm-config__icon-button dealer-crm-config__icon-button--danger"
                      onClick={() => removeFieldMapping(index)}
                      aria-label="Delete mapping"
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
              <div className="dealer-crm-config__mapping-row" key={index}>
                <Dropdown
                  ariaLabel="Our field"
                  value={mapping.source_field}
                  onChange={(v) => handleFieldMappingChange(index, "source_field", v)}
                  options={OUR_FIELD_OPTIONS}
                />
                <span className="dealer-crm-config__mapping-arrow">→</span>
                <input
                  value={mapping.target_field}
                  onChange={(e) => handleFieldMappingChange(index, "target_field", e.target.value)}
                  placeholder="Dealer CRM field name"
                />
                <label className="dealer-crm-config__toggle-switch dealer-crm-config__toggle-switch--compact">
                  <input
                    type="checkbox"
                    checked={mapping.required}
                    onChange={(e) => handleFieldMappingChange(index, "required", e.target.checked)}
                  />
                  <span className="dealer-crm-config__toggle-slider" />
                </label>
                <button
                  type="button"
                  className="dealer-crm-config__icon-button dealer-crm-config__icon-button--danger"
                  onClick={() => removeFieldMapping(index)}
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
            onClick={addFieldMapping}
            disabled={isViewUser}
            title={viewOnlyTitle}
          >
            + Add another field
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
              {saveButtonContent("Save Field Mapping")}
            </button>
          </div>
        </div>
      )
  );
}
