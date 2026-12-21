import { Loader2, Pencil, RefreshCw } from "lucide-react";
import Dropdown from "../../../ui/Dropdown/Dropdown";
import { ConnectionSummary } from "./ConnectionSummary";
import {
  AUTH_TYPES,
  AUTOPLAY_BASE_URL,
  HTTP_METHODS,
  INDIQATOR_BASE_URL,
  STAR_AUTO_CREATE_PATH,
  STAR_AUTO_UPDATE_PATH,
  STAR_AUTO_STAGING_BASE_URL,
  DIGITAL_DEALER_CREATE_PATH,
  DIGITAL_DEALER_UPDATE_PATH,
  MASKED_CREDENTIAL_PLACEHOLDER,
} from "./constants";

/**
 * ConnectionTab.jsx
 * -----------------------------------------------------------------------
 * The Connection tab: the dealer CRM's connection settings (per CRM type),
 * credentials, webhook setup, and the save / test / register actions. Shows
 * ConnectionSummary when a saved connection is not being edited.
 */

export function ConnectionTab({ crm }) {
  const {
    autoplayClientId,
    autoplayClientSecret,
    cancelConnectionEdit,
    config,
    credentialValue,
    editingConnection,
    fusionAccessKey,
    fusionSecretKey,
    fusionSigningSecret,
    genericCredentialLabel,
    handleConfigChange,
    handleRegisterWebhook,
    handleSaveConnection,
    handleTestConnection,
    hasStoredCredential,
    hasWebhookSigningSecret,
    isAutoPlay,
    isIndiqator,
    isStarAuto,
    isDigitalDealer,
    isConnectionDirty,
    isDealerStudio,
    isExternalCrm,
    isFusionSd,
    isViewUser,
    isZohoCrm,
    oauthClientId,
    oauthClientSecret,
    oauthRefreshToken,
    resetCredentialInputs,
    saveButtonContent,
    saveSuccess,
    saving,
    setAutoplayClientId,
    setAutoplayClientSecret,
    setCredentialValue,
    setEditingConnection,
    setEditingCredentials,
    setFusionAccessKey,
    setFusionSecretKey,
    setFusionSigningSecret,
    setOauthClientId,
    setOauthClientSecret,
    setOauthRefreshToken,
    showConnectionSummary,
    showMaskedCredentials,
    testResult,
    testing,
    viewOnlyTitle,
    webhookRegistering,
  } = crm;
  return (
    <div className="dealer-crm-config__form">
      {config.integration_type === "PORTAL" ? (
        <p className="dealer-crm-config__portal-note">
          This dealer uses the standard Catalyst dealer portal. No further configuration is needed —
          existing invitation and lead sync behaviour applies unchanged.
        </p>
      ) : showConnectionSummary ? (
        <ConnectionSummary
          config={config}
          hasStoredCredential={hasStoredCredential}
          hasWebhookSigningSecret={hasWebhookSigningSecret}
          canEdit={!isViewUser}
          onEdit={() => setEditingConnection(true)}
        />
      ) : (
        <>
          {editingConnection && (
            <div className="dealer-crm-config__edit-banner">
              <span>
                <Pencil size={14} /> Editing the connection. Save to apply, or cancel to keep the current settings.
              </span>
              <button type="button" className="dealer-crm-config__link-button" onClick={cancelConnectionEdit}>
                Cancel
              </button>
            </div>
          )}
          <div className="dealer-crm-config__section-title">CRM details</div>

          <div className="dealer-crm-config__field-row">
            <label>Which CRM does this dealer use?</label>
            <Dropdown
              ariaLabel="CRM type"
              value={config.crm_type}
              onChange={(v) => handleConfigChange("crm_type", v)}
              options={[
                { value: "GENERIC_REST", label: "Generic REST API" },
                { value: "ZOHO_CRM", label: "Zoho CRM (dealer's own account)" },
                { value: "FUSION_SD", label: "Fusion SD" },
                { value: "DEALER_STUDIO", label: "Dealer Studio" },
                { value: "AUTOPLAY", label: "AutoPlay" },
                { value: "INDIQATOR", label: "Indiqator (LeadDriver)" },
                { value: "STAR_AUTO", label: "Star Auto" },
                { value: "DIGITAL_DEALER", label: "Digital Dealer (Metis CRM)" },
              ]}
            />
          </div>

          <div className="dealer-crm-config__field-row">
            <label>CRM name (for your reference)</label>
            <input
              value={config.crm_name}
              onChange={(e) => handleConfigChange("crm_name", e.target.value)}
              placeholder="e.g. Salesforce, Dealer's Custom CRM"
            />
          </div>

          <div className="dealer-crm-config__field-row">
            <label>Base URL</label>
            <input
              value={config.base_url}
              onChange={(e) => handleConfigChange("base_url", e.target.value)}
              placeholder={isFusionSd ? "https://qa.fusionamspro.com/api/leadapi" : isAutoPlay ? AUTOPLAY_BASE_URL : isIndiqator ? INDIQATOR_BASE_URL : isStarAuto ? STAR_AUTO_STAGING_BASE_URL : isDigitalDealer ? "https://<base URL Digital Dealer issued>" : "https://dealer-crm.example.com"}
            />
            <span className="dealer-crm-config__field-hint">
              {isFusionSd
                ? "Fusion SD's QA environment base URL shown above — replace with their production URL when Fusion provides one."
                : isAutoPlay
                ? "AutoPlay's API base URL (https://api.autoplayauto.com)."
                : isIndiqator
                ? "Indiqator's LeadDriver API base URL (https://api.public.ramp.indiqator.com.au)."
                : isStarAuto
                ? `Star Auto's API base URL: ${STAR_AUTO_STAGING_BASE_URL} for the test environment, https://portal.starauto.com.au for production (left blank, production is used).`
                : isDigitalDealer
                ? "Digital Dealer's lead API base URL. Digital Dealer sends it with the API key by secure link (the sandbox is their demonstration dealership on the same API)."
                : isDealerStudio
                ? "Dealer Studio's API base URL — Dealer Studio support (support@dealerstudio.com.au) provides it with the API key and test dealership."
                : "The web address of the dealer's CRM's API — they can provide this, or it's shown in their CRM's developer/API settings."}
            </span>
          </div>

          {!isZohoCrm && !isFusionSd && !isDealerStudio && !isAutoPlay && !isIndiqator && !isStarAuto && !isDigitalDealer && (
            <div className="dealer-crm-config__field-row">
              <label>Authentication method</label>
              <Dropdown
                ariaLabel="Authentication type"
                value={config.auth_type}
                onChange={(v) => handleConfigChange("auth_type", v)}
                options={AUTH_TYPES}
              />
            </div>
          )}

          <div className="dealer-crm-config__section-title">Credentials</div>

          {isZohoCrm ? (
            <>
              <div className="dealer-crm-config__field-row">
                <label>Accounts domain</label>
                <input
                  value={config.oauth_accounts_domain || ""}
                  onChange={(e) => handleConfigChange("oauth_accounts_domain", e.target.value)}
                  placeholder="https://accounts.zoho.in"
                />
                <span className="dealer-crm-config__field-hint">
                  Matches the dealer's Zoho region — .com, .in, .eu, .com.au, etc.
                </span>
              </div>

              {showMaskedCredentials ? (
                <>
                  <div className="dealer-crm-config__credentials-grid">
                    <div className="dealer-crm-config__field-row">
                      <label>Client ID</label>
                      <input type="password" value={MASKED_CREDENTIAL_PLACEHOLDER} disabled readOnly />
                    </div>
                    <div className="dealer-crm-config__field-row">
                      <label>Client Secret</label>
                      <input type="password" value={MASKED_CREDENTIAL_PLACEHOLDER} disabled readOnly />
                    </div>
                    <div className="dealer-crm-config__field-row">
                      <label>Refresh Token</label>
                      <input type="password" value={MASKED_CREDENTIAL_PLACEHOLDER} disabled readOnly />
                    </div>
                  </div>
                  <span className="dealer-crm-config__field-hint">
                    Credentials are saved and encrypted.{" "}
                    <button
                      type="button"
                      className="dealer-crm-config__link-button"
                      onClick={() => setEditingCredentials(true)}
                      disabled={isViewUser}
                      title={viewOnlyTitle}
                    >
                      Edit credentials
                    </button>
                  </span>
                </>
              ) : (
                <>
                  <div className="dealer-crm-config__credentials-grid">
                    <div className="dealer-crm-config__field-row">
                      <label>Client ID</label>
                      <input
                        type="password"
                        value={oauthClientId}
                        onChange={(e) => setOauthClientId(e.target.value)}
                        placeholder="Enter Client ID"
                        autoComplete="new-password"
                      />
                    </div>
                    <div className="dealer-crm-config__field-row">
                      <label>Client Secret</label>
                      <input
                        type="password"
                        value={oauthClientSecret}
                        onChange={(e) => setOauthClientSecret(e.target.value)}
                        placeholder="Enter Client Secret"
                        autoComplete="new-password"
                      />
                    </div>
                    <div className="dealer-crm-config__field-row">
                      <label>Refresh Token</label>
                      <input
                        type="password"
                        value={oauthRefreshToken}
                        onChange={(e) => setOauthRefreshToken(e.target.value)}
                        placeholder="Enter Refresh Token"
                        autoComplete="new-password"
                      />
                    </div>
                  </div>
                  {hasStoredCredential && (
                    <button
                      type="button"
                      className="dealer-crm-config__link-button"
                      onClick={resetCredentialInputs}
                    >
                      Cancel
                    </button>
                  )}
                </>
              )}
            </>
          ) : (isAutoPlay || isIndiqator) ? (
            showMaskedCredentials ? (
              <>
                <div className="dealer-crm-config__credentials-grid">
                  <div className="dealer-crm-config__field-row">
                    <label>Client ID</label>
                    <input type="password" value={MASKED_CREDENTIAL_PLACEHOLDER} disabled readOnly />
                  </div>
                  <div className="dealer-crm-config__field-row">
                    <label>Client Secret</label>
                    <input type="password" value={MASKED_CREDENTIAL_PLACEHOLDER} disabled readOnly />
                  </div>
                </div>
                <span className="dealer-crm-config__field-hint">
                  Credentials are saved and encrypted.{" "}
                  <button
                    type="button"
                    className="dealer-crm-config__link-button"
                    onClick={() => setEditingCredentials(true)}
                    disabled={isViewUser}
                    title={viewOnlyTitle}
                  >
                    Edit credentials
                  </button>
                </span>
              </>
            ) : (
              <>
                <div className="dealer-crm-config__credentials-grid">
                  <div className="dealer-crm-config__field-row">
                    <label>Client ID</label>
                    <input
                      type="password"
                      value={autoplayClientId}
                      onChange={(e) => setAutoplayClientId(e.target.value)}
                      placeholder={isIndiqator ? "Enter Indiqator Client ID" : "Enter AutoPlay Client ID"}
                      autoComplete="new-password"
                    />
                  </div>
                  <div className="dealer-crm-config__field-row">
                    <label>Client Secret</label>
                    <input
                      type="password"
                      value={autoplayClientSecret}
                      onChange={(e) => setAutoplayClientSecret(e.target.value)}
                      placeholder={isIndiqator ? "Enter Indiqator Client Secret" : "Enter AutoPlay Client Secret"}
                      autoComplete="new-password"
                    />
                  </div>
                </div>
                <span className="dealer-crm-config__field-hint">
                  The OAuth client credentials {isIndiqator ? "Indiqator" : "AutoPlay"} issued for MG. They are encrypted when saved.
                </span>
                {hasStoredCredential && (
                  <button
                    type="button"
                    className="dealer-crm-config__link-button"
                    onClick={resetCredentialInputs}
                  >
                    Cancel
                  </button>
                )}
              </>
            )
          ) : isFusionSd ? (
            <>
              {showMaskedCredentials ? (
                <>
                  <div className="dealer-crm-config__credentials-grid">
                    <div className="dealer-crm-config__field-row">
                      <label>Access Key</label>
                      <input type="password" value={MASKED_CREDENTIAL_PLACEHOLDER} disabled readOnly />
                    </div>
                    <div className="dealer-crm-config__field-row">
                      <label>Secret Key</label>
                      <input type="password" value={MASKED_CREDENTIAL_PLACEHOLDER} disabled readOnly />
                    </div>
                  </div>
                  <span className="dealer-crm-config__field-hint">
                    Credentials are saved and encrypted.{" "}
                    <button
                      type="button"
                      className="dealer-crm-config__link-button"
                      onClick={() => setEditingCredentials(true)}
                      disabled={isViewUser}
                      title={viewOnlyTitle}
                    >
                      Edit credentials
                    </button>
                  </span>
                </>
              ) : (
                <>
                  <div className="dealer-crm-config__credentials-grid">
                    <div className="dealer-crm-config__field-row">
                      <label>Access Key</label>
                      <input
                        type="password"
                        value={fusionAccessKey}
                        onChange={(e) => setFusionAccessKey(e.target.value)}
                        placeholder="Enter Access Key"
                        autoComplete="new-password"
                      />
                    </div>
                    <div className="dealer-crm-config__field-row">
                      <label>Secret Key</label>
                      <input
                        type="password"
                        value={fusionSecretKey}
                        onChange={(e) => setFusionSecretKey(e.target.value)}
                        placeholder="Enter Secret Key"
                        autoComplete="new-password"
                      />
                    </div>
                  </div>
                  {hasStoredCredential && (
                    <button
                      type="button"
                      className="dealer-crm-config__link-button"
                      onClick={resetCredentialInputs}
                    >
                      Cancel
                    </button>
                  )}
                </>
              )}
              {/* Fusion signs its status webhooks with a secret the dealer issues (Standard Webhooks). */}
              <div className="dealer-crm-config__field-row">
                <label>Webhook Signing Secret</label>
                <input
                  type="password"
                  value={fusionSigningSecret}
                  onChange={(e) => setFusionSigningSecret(e.target.value)}
                  placeholder={hasWebhookSigningSecret ? MASKED_CREDENTIAL_PLACEHOLDER : "whsec_..."}
                  autoComplete="new-password"
                  disabled={isViewUser}
                  title={viewOnlyTitle}
                />
                <span className="dealer-crm-config__field-hint">
                  {hasWebhookSigningSecret
                    ? "A signing secret is saved and encrypted. Enter a new one only to replace it."
                    : "The secret Fusion signs this dealer's webhooks with. Needed for status updates from Fusion."}
                </span>
              </div>
            </>
          ) : showMaskedCredentials ? (
            <div className="dealer-crm-config__field-row">
              <label>{genericCredentialLabel()}</label>
              <input type="password" value={MASKED_CREDENTIAL_PLACEHOLDER} disabled readOnly />
              <span className="dealer-crm-config__field-hint">
                A credential is saved and encrypted.{" "}
                <button
                  type="button"
                  className="dealer-crm-config__link-button"
                  onClick={() => setEditingCredentials(true)}
                  disabled={isViewUser}
                  title={viewOnlyTitle}
                >
                  Edit credential
                </button>
              </span>
            </div>
          ) : (
            <div className="dealer-crm-config__field-row">
              <label>{genericCredentialLabel()}</label>
              <input
                type="password"
                value={credentialValue}
                onChange={(e) => setCredentialValue(e.target.value)}
                placeholder={isStarAuto ? "Enter the Star Auto API key" : isDigitalDealer ? "Enter the Digital Dealer API key" : "Enter credential"}
                autoComplete="new-password"
              />
              {isStarAuto && (
                <span className="dealer-crm-config__field-hint">
                  The API key Star Auto IT issued for MG (sent in X-API-Key, and as the key of the X-Signature
                  HMAC). It is encrypted when saved.
                </span>
              )}
              {isDigitalDealer && (
                <span className="dealer-crm-config__field-hint">
                  The API key Digital Dealer issued for MG (sent in X-API-Key). It is encrypted when saved.
                </span>
              )}
              {hasStoredCredential && (
                <button
                  type="button"
                  className="dealer-crm-config__link-button"
                  onClick={resetCredentialInputs}
                >
                  Cancel
                </button>
              )}
            </div>
          )}

          {isDealerStudio && (
            // Dealer Studio signs its Lead Cluster Webhook (X-Signature) with a secret it issues on request.
            <div className="dealer-crm-config__field-row">
              <label>Webhook Signing Secret</label>
              <input
                type="password"
                value={fusionSigningSecret}
                onChange={(e) => setFusionSigningSecret(e.target.value)}
                placeholder={hasWebhookSigningSecret ? MASKED_CREDENTIAL_PLACEHOLDER : "Secret from Dealer Studio"}
                autoComplete="new-password"
                disabled={isViewUser}
                title={viewOnlyTitle}
              />
              <span className="dealer-crm-config__field-hint">
                {hasWebhookSigningSecret
                  ? "A signing secret is saved and encrypted. Enter a new one only to replace it."
                  : "The secret Dealer Studio signs this dealer's webhooks with (ask support@dealerstudio.com.au). Needed for status updates from Dealer Studio."}
              </span>
            </div>
          )}

          {isDealerStudio && (
            <div className="dealer-crm-config__field-row">
              <label>Dealership Slug</label>
              <input
                value={config.dealership_slug || ""}
                onChange={(e) => handleConfigChange("dealership_slug", e.target.value)}
                placeholder="e.g. mg-test"
                autoComplete="off"
                disabled={isViewUser}
                title={viewOnlyTitle}
              />
              <span className="dealer-crm-config__field-hint">
                Dealer Studio's slug for this dealership. When set, it is sent instead of MG's dealer code.
                Leave blank only if Dealer Studio has set this dealer's MG code up on their side.
              </span>
            </div>
          )}

          {isDealerStudio && (
            <div className="dealer-crm-config__field-row">
              <label>Dealership Location ID</label>
              <input
                value={config.dealership_location_id || ""}
                onChange={(e) => handleConfigChange("dealership_location_id", e.target.value.replace(/\D/g, ""))}
                placeholder="e.g. 4821"
                inputMode="numeric"
                autoComplete="off"
                disabled={isViewUser}
                title={viewOnlyTitle}
              />
              <span className="dealer-crm-config__field-hint">
                Dealer Studio's numeric location id for this dealer, sent as <code>location_id</code> with every lead.
                Needed when several dealers share one dealership slug. Leave blank if this dealer has its own slug.
              </span>
            </div>
          )}

          {isAutoPlay && (
            <>
              <div className="dealer-crm-config__section-title">AutoPlay account</div>
              <div className="dealer-crm-config__credentials-grid">
                {[
                  ["autoplay_dealer_id", "AutoPlay Dealer ID", "e.g. 2220"],
                  ["autoplay_yard_id", "AutoPlay Yard ID", "e.g. 10520"],
                  ["autoplay_source_id", "Source ID", "e.g. 2685"],
                  ["autoplay_campaign_id", "Book a Test Drive Campaign ID", "e.g. 17188"],
                ].map(([field, label, placeholder]) => (
                  <div className="dealer-crm-config__field-row" key={field}>
                    <label>{label}</label>
                    <input
                      value={config[field] || ""}
                      onChange={(e) => handleConfigChange(field, e.target.value.replace(/\D/g, ""))}
                      placeholder={placeholder}
                      inputMode="numeric"
                      autoComplete="off"
                      disabled={isViewUser}
                      title={viewOnlyTitle}
                    />
                  </div>
                ))}
              </div>
              <span className="dealer-crm-config__field-hint">
                AutoPlay's numeric ids for this dealer, sent with every lead. Dealer ID and the Test Drive
                campaign are required. Only Test Drive enquiries are sent to AutoPlay for now.
              </span>
            </>
          )}

          {isIndiqator && (
            <>
              <div className="dealer-crm-config__section-title">Indiqator account</div>
              <div className="dealer-crm-config__field-row">
                <label>Department ID</label>
                <input
                  value={config.indiqator_department_id || ""}
                  onChange={(e) => handleConfigChange("indiqator_department_id", e.target.value.trim())}
                  placeholder="e.g. 06ec3388-4d3a-482d-9239-c1c138e959ab"
                  autoComplete="off"
                  disabled={isViewUser}
                  title={viewOnlyTitle}
                />
                <span className="dealer-crm-config__field-hint">
                  The department Indiqator gave for this dealer. Every lead is created there; "Connect Dealer CRM"
                  checks it with Indiqator without sending a lead. Indiqator has no update API, so only new leads are sent.
                </span>
              </div>
            </>
          )}

          <div className="dealer-crm-config__section-title">Lead endpoints</div>

          <div className="dealer-crm-config__field-row-inline">
            <div>
              <label>Create Lead URL path</label>
              <input
                value={config.create_lead_endpoint}
                onChange={(e) => handleConfigChange("create_lead_endpoint", e.target.value)}
                placeholder={isZohoCrm ? "/crm/v8/Leads" : isFusionSd ? "/v1/leads" : (isDealerStudio || isAutoPlay) ? "/api/v1/leads" : isStarAuto ? STAR_AUTO_CREATE_PATH : isDigitalDealer ? DIGITAL_DEALER_CREATE_PATH : "/api/leads"}
              />
            </div>
            <div>
              <label>Update Lead URL path</label>
              <input
                value={isStarAuto ? STAR_AUTO_UPDATE_PATH : isDigitalDealer ? DIGITAL_DEALER_UPDATE_PATH : config.update_lead_endpoint}
                onChange={(e) => handleConfigChange("update_lead_endpoint", e.target.value)}
                placeholder={isZohoCrm ? "/crm/v8/Leads/{externalLeadId}" : "/api/leads/{externalLeadId}"}
                readOnly={isStarAuto || isDigitalDealer}
                title={isStarAuto ? "Star Auto updates a lead by MG's Enquiry ID: PATCH on the create path plus /{mgLeadId}. Set automatically." : isDigitalDealer ? "Digital Dealer updates a lead by MG's Enquiry ID (PATCH). Set automatically." : undefined}
              />
            </div>
            <div>
              <label>Create method</label>
              <Dropdown
                ariaLabel="Create HTTP method"
                value={config.http_method}
                onChange={(v) => handleConfigChange("http_method", v)}
                options={HTTP_METHODS}
              />
            </div>
            <div>
              <label>Update method</label>
              <Dropdown
                ariaLabel="Update HTTP method"
                value={config.update_http_method || "PUT"}
                onChange={(v) => handleConfigChange("update_http_method", v)}
                options={HTTP_METHODS}
              />
            </div>
          </div>

          {/* NEW: toggle-switch style instead of a plain
              checkbox. Same checked/onChange wiring —
              config.webhook_enabled and
              handleConfigChange are untouched. */}
          <label className="dealer-crm-config__toggle-row">
            <span className="dealer-crm-config__toggle-switch">
              <input
                type="checkbox"
                checked={config.webhook_enabled}
                onChange={(e) => handleConfigChange("webhook_enabled", e.target.checked)}
              />
              <span className="dealer-crm-config__toggle-slider" />
            </span>
            <span className="dealer-crm-config__toggle-row-label">
              Let the dealer's CRM send updates back to us automatically
            </span>
          </label>

          {testResult && (
            <div
              className={`dealer-crm-config__test-result ${
                testResult.ok ? "dealer-crm-config__test-result--ok" : "dealer-crm-config__test-result--error"
              }`}
            >
              {testResult.ok ? (
                <>Connection successful — the dealer's CRM responded in {testResult.responseTimeMs}ms.</>
              ) : (
                <>Connection failed{testResult.httpStatus ? ` (HTTP ${testResult.httpStatus})` : ""}: {testResult.message}</>
              )}
            </div>
          )}
        </>
      )}

      <div className="dealer-crm-config__actions">
        {isExternalCrm && (
          <button
            type="button"
            className="dealer-crm-config__button--outline"
            onClick={handleTestConnection}
            disabled={testing || !config.base_url || isViewUser}
            title={viewOnlyTitle}
          >
            {testing ? <Loader2 size={14} className="dealer-crm-config__spin" /> : <RefreshCw size={14} />}
            {testing ? "Connecting…" : "Connect Dealer CRM"}
          </button>
        )}

        {isExternalCrm && isZohoCrm && (
          <button
            type="button"
            className="dealer-crm-config__button--outline"
            onClick={handleRegisterWebhook}
            disabled={webhookRegistering || testing || isConnectionDirty || !hasStoredCredential || !config.webhook_enabled || isViewUser}
            title={viewOnlyTitle}
          >
            {webhookRegistering ? <Loader2 size={14} className="dealer-crm-config__spin" /> : <RefreshCw size={14} />}
            {webhookRegistering ? "Renewing webhook…" : "Renew Dealer Webhook"}
          </button>
        )}

        {isConnectionDirty && (
          <div className="dealer-crm-config__unsaved-bar">
            <span className="dealer-crm-config__unsaved-text">
              <span className="dealer-crm-config__unsaved-dot" />
              Unsaved changes
            </span>
            <button
              type="button"
              className={`dealer-crm-config__button--primary ${saveSuccess ? "dealer-crm-config__button--success" : ""}`}
              onClick={handleSaveConnection}
              disabled={saving || isViewUser}
              title={viewOnlyTitle}
            >
              {saveButtonContent("Save Configuration")}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
