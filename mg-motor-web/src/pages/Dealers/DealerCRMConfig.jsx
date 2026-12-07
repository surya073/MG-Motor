import { ROUTES } from "../../constants/routes.constants";
import {
  ArrowLeft,
  Plug,
  ShieldCheck,
  ArrowLeftRight,
  ListChecks,
  ScrollText,
  RefreshCw,
  Loader2,
  Lock,
  CheckCircle2,
  ChevronDown,
  AlertTriangle,
  Pencil,
  Trash2,
  Info,
  Copy,
  Eye,
  EyeOff,
  Store,
  Search as SearchIcon,
  X as ClearIcon,
} from "lucide-react";
import Table from "../../ui/Table/Table";
import Badge from "../../ui/Badge/Badge";
import Dropdown from "../../ui/Dropdown/Dropdown";
import Skeleton from "../../ui/Skeleton/Skeleton";
import { ListSkeleton } from "../../ui/Skeleton/PageSkeletons";
import Modal, { ModalCloseButton } from "../../ui/Modal/Modal";
import mgLogo from "../../assets/images/mg-logo-single.png";
import "./DealerCRMConfig.css";
import "../../ui/Skeleton/Skeleton.css";
import {
  AUTH_TYPES,
  AUTOPLAY_BASE_URL,
  CRM_TYPE_LABELS,
  HTTP_METHODS,
  MASKED_CREDENTIAL_PLACEHOLDER,
  OUR_FIELD_OPTIONS,
} from "./crmConfig/constants";
import {
  formatQueuedDate,
  isDealerConnected,
  isPushOn,
  tabStepClass,
} from "./crmConfig/utils";
import { ConnectionSummary } from "./crmConfig/ConnectionSummary";
import { PaginationBar } from "./crmConfig/PaginationBar";
import { LogDetailOffcanvas } from "./crmConfig/LogDetailOffcanvas";
import { useDealerCrmConfig } from "./crmConfig/useDealerCrmConfig";

/**
 * DealerCRMConfig.jsx
 * -----------------------------------------------------------------------
 * (unchanged doc comment — see original file)
 */

export default function DealerCRMConfig() {
  const {
    activeLogDetail,
    addFieldMapping,
    addStatusMapping,
    applyAutoPlayDefaultFieldMap,
    applyAutoPlayDefaultStatusMap,
    applyDealerStudioDefaultFieldMap,
    applyDealerStudioDefaultStatusMap,
    applyFusionDefaultFieldMap,
    applyFusionDefaultStatusMap,
    applyVerifiedAu008StatusMap,
    autoplayClientId,
    autoplayClientSecret,
    cancelConnectionEdit,
    closeWebhookInfo,
    config,
    configLoading,
    confirmPushOn,
    confirmRemoveConnection,
    connCounts,
    connFilter,
    copyText,
    credentialValue,
    dealerPage,
    dealerPageSize,
    dealersLoading,
    editingConnection,
    expandedDealers,
    fieldMappings,
    filteredDealers,
    fusionAccessKey,
    fusionSecretKey,
    fusionSigningSecret,
    genericCredentialLabel,
    handleConfigChange,
    handleFieldMappingChange,
    handlePushToggle,
    handleRefreshStatusPicklist,
    handleRegisterWebhook,
    handleSaveConnection,
    handleSaveMappings,
    handleSelectDealer,
    handleStatusMappingChange,
    handleStatusMappingDirection,
    handleTabChange,
    handleTestConnection,
    hasStoredCredential,
    hasWebhookSigningSecret,
    isAutoPlay,
    isConnectionDirty,
    isConnectionVerified,
    isDealerStudio,
    isExternalCrm,
    isFieldRowSaved,
    isFusionSd,
    isStatusRowSaved,
    isTopConnected,
    isViewUser,
    isZohoCrm,
    logColumns,
    logs,
    logsLoading,
    logsPage,
    logsPageSize,
    mappingsLocked,
    navigate,
    oauthClientId,
    oauthClientSecret,
    oauthRefreshToken,
    openRemoveDialog,
    openWebhookInfo,
    ourFieldLabel,
    ourStatusLabel,
    paginatedDealers,
    paginatedLogs,
    picklistRefreshing,
    pushBusy,
    pushChoice,
    pushDialog,
    removeBusy,
    removeDialogOpen,
    removeFieldMapping,
    removeStatusMapping,
    resetCredentialInputs,
    saveButtonContent,
    saveSuccess,
    saving,
    search,
    selectedDealer,
    setActiveLogDetail,
    setAutoplayClientId,
    setAutoplayClientSecret,
    setConnFilter,
    setCredentialValue,
    setDealerPage,
    setDealerPageSize,
    setEditingConnection,
    setEditingCredentials,
    setFusionAccessKey,
    setFusionSecretKey,
    setFusionSigningSecret,
    setLogsPage,
    setLogsPageSize,
    setOauthClientId,
    setOauthClientSecret,
    setOauthRefreshToken,
    setPushChoice,
    setPushDialog,
    setRemoveDialogOpen,
    setSearch,
    setShowWebhookSecret,
    showConnectionSummary,
    showMaskedCredentials,
    showWebhookSecret,
    startEditingFieldMapping,
    startEditingStatusMapping,
    statusMappings,
    statusOptionsFor,
    stepCompleted,
    tab,
    testResult,
    testing,
    toggleDealerExpand,
    viewOnlyTitle,
    webhookInfo,
    webhookInfoLoading,
    webhookInfoOpen,
    webhookRegistering,
  } = useDealerCrmConfig();
  return (
    <div className="dealer-crm-config">
      {pushDialog && selectedDealer && (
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
      )}
      {webhookInfoOpen && selectedDealer && (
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
      )}
      {removeDialogOpen && selectedDealer && (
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
      )}
      <button type="button" className="dealer-crm-config__back" onClick={() => navigate(ROUTES.SETTINGS)}>
        <ArrowLeft size={15} />
        Back to Settings
      </button>
      <div className="dealer-crm-config__layout">
        {/* ---------- Left: dealer picker ---------- */}
               <div className="dealer-crm-config__panel dealer-crm-config__panel--list">
          <div className="dealer-crm-config__panel-header">
            <img src={mgLogo} alt="MG Motor" className="dealer-crm-config__brand-logo" />
            <h3>Our Dealers</h3>
            <span className="dealer-crm-config__count">{dealersLoading ? <Skeleton width={14} height={10} radius="var(--radius-full)" /> : connCounts.all}</span>
          </div>

          <div className="dealer-crm-config__search">
            <SearchIcon size={15} className="dealer-crm-config__search-icon" aria-hidden="true" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by name, code, or region…"
              aria-label="Search dealers"
            />
            {search && (
              <button
                type="button"
                className="dealer-crm-config__search-clear"
                aria-label="Clear search"
                onClick={() => setSearch("")}
              >
                <ClearIcon size={14} />
              </button>
            )}
          </div>

          <div className="dealer-crm-config__filters" role="group" aria-label="Filter by connection">
            {[
              ["all", "All"],
              ["connected", "Connected"],
              ["pending", "Not connected"],
            ].map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`dealer-crm-config__chip${connFilter === key ? " dealer-crm-config__chip--active" : ""}`}
                onClick={() => setConnFilter(key)}
                aria-pressed={connFilter === key}
              >
                {label}
                <span>{dealersLoading ? <Skeleton width={14} height={10} radius="var(--radius-full)" /> : connCounts[key]}</span>
              </button>
            ))}
          </div>

          {dealersLoading ? (
            <div className="dealer-crm-config__dealer-list-scroll">
              {/* Same shape as a dealer row: icon, name + code, status pill. */}
              <ListSkeleton rows={6} />
            </div>
          ) : (
            <>
              <div className="dealer-crm-config__dealer-list-scroll">
                {paginatedDealers.length === 0 ? (
                  <p className="dealer-crm-config__empty-list">No dealers found</p>
                ) : (
                  paginatedDealers.map((dealer) => {
                    const isSelected = dealer.dealer_code === selectedDealer?.dealer_code;
                    const isExpanded = expandedDealers.has(dealer.dealer_code);
                    const connected = isDealerConnected(dealer);
                    return (
                      <div
                        key={dealer.dealer_code}
                        className={`dealer-crm-config__dealer-card ${
                          connected
                            ? "dealer-crm-config__dealer-card--connected"
                            : "dealer-crm-config__dealer-card--pending"
                        } ${isSelected ? "dealer-crm-config__dealer-card--selected" : ""}`}
                      >
                        <button
                          type="button"
                          className="dealer-crm-config__dealer-row"
                          onClick={() => handleSelectDealer(dealer)}
                        >
                          <div className="dealer-crm-config__dealer-logo-wrap">
                            <img src={mgLogo} alt="" className="dealer-crm-config__dealer-logo" />
                            {/* NEW: tick badge on the logo itself, visible
                                without expanding the card — the border/bg
                                tint already signals connected state at a
                                glance, this adds an explicit icon too. */}
                            {connected && (
                              <span className="dealer-crm-config__dealer-connected-tick" aria-label="Connected">
                                <CheckCircle2 size={12} strokeWidth={2.5} />
                              </span>
                            )}
                          </div>
                          <div className="dealer-crm-config__dealer-info">
                            <span className="dealer-crm-config__dealer-name">{dealer.dealer_name}</span>
                            <span className="dealer-crm-config__dealer-code">{dealer.dealer_code}</span>
                          </div>
                          <span
                            role="button"
                            tabIndex={0}
                            aria-label={isExpanded ? "Collapse dealer details" : "Expand dealer details"}
                            className={`dealer-crm-config__chevron ${
                              isExpanded ? "dealer-crm-config__chevron--open" : ""
                            }`}
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleDealerExpand(dealer.dealer_code);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.stopPropagation();
                                e.preventDefault();
                                toggleDealerExpand(dealer.dealer_code);
                              }
                            }}
                          >
                            <ChevronDown size={16} />
                          </span>
                        </button>

                        {isExpanded && (
                          <div className="dealer-crm-config__dealer-expand">
                            {connected && (
                              <Badge tone="active" fixed>
                                Connected
                              </Badge>
                            )}
                            <Badge tone="info" fixed>
                              {dealer.region || "—"}
                            </Badge>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>

              <PaginationBar
                compact
                page={dealerPage}
                pageSize={dealerPageSize}
                total={filteredDealers.length}
                onPageChange={setDealerPage}
                onPageSizeChange={(size) => {
                  setDealerPageSize(size);
                  setDealerPage(1);
                }}
              />
            </>
          )}
        </div>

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
                  {tab === "connection" && (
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
                              placeholder={isFusionSd ? "https://qa.fusionamspro.com/api/leadapi" : isAutoPlay ? AUTOPLAY_BASE_URL : "https://dealer-crm.example.com"}
                            />
                            <span className="dealer-crm-config__field-hint">
                              {isFusionSd
                                ? "Fusion SD's QA environment base URL shown above — replace with their production URL when Fusion provides one."
                                : isAutoPlay
                                ? "AutoPlay's API base URL (https://api.autoplayauto.com)."
                                : isDealerStudio
                                ? "Dealer Studio's API base URL — Dealer Studio support (support@dealerstudio.com.au) provides it with the API key and test dealership."
                                : "The web address of the dealer's CRM's API — they can provide this, or it's shown in their CRM's developer/API settings."}
                            </span>
                          </div>

                          {!isZohoCrm && !isFusionSd && !isDealerStudio && !isAutoPlay && (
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
                          ) : isAutoPlay ? (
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
                                      placeholder="Enter AutoPlay Client ID"
                                      autoComplete="new-password"
                                    />
                                  </div>
                                  <div className="dealer-crm-config__field-row">
                                    <label>Client Secret</label>
                                    <input
                                      type="password"
                                      value={autoplayClientSecret}
                                      onChange={(e) => setAutoplayClientSecret(e.target.value)}
                                      placeholder="Enter AutoPlay Client Secret"
                                      autoComplete="new-password"
                                    />
                                  </div>
                                </div>
                                <span className="dealer-crm-config__field-hint">
                                  The OAuth client credentials AutoPlay issued for MG. They are encrypted when saved.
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
                                placeholder="Enter credential"
                                autoComplete="new-password"
                              />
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

                          <div className="dealer-crm-config__section-title">Lead endpoints</div>

                          <div className="dealer-crm-config__field-row-inline">
                            <div>
                              <label>Create Lead URL path</label>
                              <input
                                value={config.create_lead_endpoint}
                                onChange={(e) => handleConfigChange("create_lead_endpoint", e.target.value)}
                                placeholder={isZohoCrm ? "/crm/v8/Leads" : isFusionSd ? "/v1/leads" : (isDealerStudio || isAutoPlay) ? "/api/v1/leads" : "/api/leads"}
                              />
                            </div>
                            <div>
                              <label>Update Lead URL path</label>
                              <input
                                value={config.update_lead_endpoint}
                                onChange={(e) => handleConfigChange("update_lead_endpoint", e.target.value)}
                                placeholder={isZohoCrm ? "/crm/v8/Leads/{externalLeadId}" : "/api/leads/{externalLeadId}"}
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
                  )}

                  {tab === "fields" && isExternalCrm && (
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
                  )}

                  {tab === "status" && isExternalCrm && (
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
                  )}

                  {tab === "logs" && (
                    <>
                      <Table
                        columns={logColumns}
                        rows={paginatedLogs}
                        loading={logsLoading}
                        emptyMessage="No integration activity yet"
                        onRowClick={(row) => setActiveLogDetail(row)}
                        showSerial={false}
                      />
                      {!logsLoading && logs.length > 0 && (
                        <PaginationBar
                          page={logsPage}
                          pageSize={logsPageSize}
                          total={logs.length}
                          onPageChange={setLogsPage}
                          onPageSizeChange={(size) => {
                            setLogsPageSize(size);
                            setLogsPage(1);
                          }}
                        />
                      )}
                    </>
                  )}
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
