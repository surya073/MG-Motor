import Badge from "../../../ui/Badge/Badge";
import CloseButton from "../../../ui/CloseButton/CloseButton";
import { ScenarioBadge } from "./ScenarioBadge";
import { DETAIL_TABS, SCENARIO_CATALOG, STATUS_TONES } from "./constants";
import { classifyErrorText } from "./scenarios";
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  FileCheck2,
  FileWarning,
  Info,
  Link2,
  RefreshCw,
} from "lucide-react";

/**
 * SyncDetailOffcanvas.jsx
 * -----------------------------------------------------------------------
 * Side panel with one sync run's details: scenario banner or mixed-outcome
 * breakdown, Overview / Records / Errors tabs, and Retry Sync.
 */

export function SyncDetailOffcanvas({ crm }) {
  const {
    activeTab,
    anySyncing,
    footnote,
    handleRetryFromDetail,
    hasUnhappy,
    isMixedOutcome,
    isViewUser,
    selectedErrorEntries,
    selectedLog,
    selectedScenarios,
    setActiveTab,
    setSelectedLog,
    syncInfoFields,
    timeFields,
    viewOnlyTitle,
  } = crm;
  return (
    <>
      <div className="sync-logs__offcanvas-backdrop" onClick={() => setSelectedLog(null)}>
        <div
          className="sync-logs__offcanvas"
          role="dialog"
          aria-modal="true"
          aria-label="Sync details"
          onClick={(event) => event.stopPropagation()}
        >
          <div className="sync-logs__offcanvas-header">
            <div className="sync-logs__offcanvas-header-left">
              <span className="sync-logs__offcanvas-icon">
                <Link2 size={20} />
              </span>
              <div>
                <h2>Sync Details</h2>
                <p>View complete information about this CRM sync operation.</p>
              </div>
            </div>
            <div className="sync-logs__offcanvas-header-right">
              {selectedScenarios.map((s) => (
                <ScenarioBadge key={s.code} scenario={s} />
              ))}
              <Badge tone={STATUS_TONES[selectedLog.status] || "neutral"}>{selectedLog.status}</Badge>
              <CloseButton onClick={() => setSelectedLog(null)} />
            </div>
          </div>

          <div className="sync-logs__offcanvas-body">
            {isMixedOutcome ? (
              <div className="sync-logs__scenario-breakdown">
                <h4>
                  <Info size={15} /> This run had a mixed outcome — {selectedScenarios.length} distinct
                  result{selectedScenarios.length === 1 ? "" : "s"}
                </h4>
                {selectedScenarios.map((s) => (
                  <div
                    key={s.code}
                    className="sync-logs__scenario-breakdown-row"
                    style={{ borderLeftColor: s.info.color.text }}
                  >
                    <ScenarioBadge scenario={s} />
                    <span className="sync-logs__scenario-breakdown-desc">{s.info.description}</span>
                  </div>
                ))}
              </div>
            ) : (
              selectedScenarios[0] && (
                <div
                  className="sync-logs__path-banner"
                  style={{
                    backgroundColor: selectedScenarios[0].info.color.bg,
                    borderColor: selectedScenarios[0].info.color.text,
                  }}
                >
                  <span
                    className="sync-logs__path-banner-icon"
                    style={{ backgroundColor: "var(--color-surface-glass-strong)", color: selectedScenarios[0].info.color.text }}
                  >
                    {selectedScenarios[0].info.path === "happy" ? (
                      <CheckCircle2 size={22} />
                    ) : (
                      <AlertTriangle size={22} />
                    )}
                  </span>
                  <div className="sync-logs__path-banner-text">
                    <h3 style={{ color: selectedScenarios[0].info.color.text }}>
                      {selectedScenarios[0].info.path === "happy" ? "Happy" : "Unhappy"}{" "}
                      {selectedScenarios[0].info.number} — {selectedScenarios[0].info.label}
                    </h3>
                    <p>{selectedScenarios[0].info.description}</p>
                  </div>
                  <span
                    className="sync-logs__path-banner-decor"
                    style={{ color: selectedScenarios[0].info.color.text }}
                  >
                    {selectedScenarios[0].info.path === "happy" ? (
                      <FileCheck2 size={44} />
                    ) : (
                      <FileWarning size={44} />
                    )}
                  </span>
                </div>
              )
            )}

            <div className="sync-logs__offcanvas-tabs" role="tablist">
              {DETAIL_TABS.map((tab) => {
                const count =
                  tab.key === "records"
                    ? selectedLog.total_records_fetched
                    : tab.key === "errors"
                    ? selectedErrorEntries.length
                    : null;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    role="tab"
                    aria-selected={activeTab === tab.key}
                    className={`sync-logs__offcanvas-tab ${
                      activeTab === tab.key ? "sync-logs__offcanvas-tab--active" : ""
                    }`}
                    onClick={() => setActiveTab(tab.key)}
                  >
                    {tab.label}
                    {count !== null && count !== undefined && (
                      <span className="sync-logs__offcanvas-tab-count">{count}</span>
                    )}
                  </button>
                );
              })}
            </div>

            {activeTab === "overview" && (
              <>
                <section className="sync-logs__detail-section">
                  <h4>
                    <Database size={15} /> Sync Information
                  </h4>
                  <div className="sync-logs__detail-grid">
                    {syncInfoFields.map((field) => (
                      <div className="sync-logs__detail-field" key={field.label}>
                        <span className="sync-logs__detail-field-icon">
                          <field.icon size={15} />
                        </span>
                        <div>
                          <span className="sync-logs__detail-field-label">{field.label}</span>
                          {field.badge ? (
                            <div>
                              <Badge tone={STATUS_TONES[field.value] || "neutral"}>{field.value}</Badge>
                            </div>
                          ) : (
                            <span className="sync-logs__detail-field-value">{field.value}</span>
                          )}
                        </div>
                      </div>
                    ))}
                    {timeFields.map((field) => (
                      <div className="sync-logs__detail-field" key={field.label}>
                        <span className="sync-logs__detail-field-icon">
                          <field.icon size={15} />
                        </span>
                        <div>
                          <span className="sync-logs__detail-field-label">{field.label}</span>
                          <span className="sync-logs__detail-field-value">{field.value}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>

                <section className="sync-logs__detail-section">
                  <h4>
                    <Link2 size={15} /> Sync Summary
                  </h4>
                  <div className="sync-logs__stat-grid">
                    <div className="sync-logs__stat">
                      <span className="sync-logs__stat-icon sync-logs__stat-icon--neutral">
                        <Database size={15} />
                      </span>
                      <span className="sync-logs__stat-label">Total Records</span>
                      <span className="sync-logs__stat-value">{selectedLog.total_records_fetched ?? 0}</span>
                    </div>
                    <div className="sync-logs__stat">
                      <span className="sync-logs__stat-icon sync-logs__stat-icon--success">
                        <CheckCircle2 size={15} />
                      </span>
                      <span className="sync-logs__stat-label">Inserted</span>
                      <span className="sync-logs__stat-value">{selectedLog.records_inserted ?? 0}</span>
                    </div>
                    <div className="sync-logs__stat">
                      <span className="sync-logs__stat-icon sync-logs__stat-icon--info">
                        <RefreshCw size={15} />
                      </span>
                      <span className="sync-logs__stat-label">Updated</span>
                      <span className="sync-logs__stat-value">{selectedLog.records_updated ?? 0}</span>
                    </div>
                    <div className="sync-logs__stat">
                      <span className="sync-logs__stat-icon sync-logs__stat-icon--danger">
                        <AlertTriangle size={15} />
                      </span>
                      <span className="sync-logs__stat-label">Failed</span>
                      <span className="sync-logs__stat-value">{selectedLog.records_failed ?? 0}</span>
                    </div>
                  </div>
                </section>
              </>
            )}

            {activeTab === "records" && (
              <section className="sync-logs__detail-section">
                <h4>
                  <Database size={15} /> Outcome breakdown
                </h4>
                <div className="sync-logs__scenario-breakdown">
                  {selectedScenarios.map((s) => (
                    <div
                      key={s.code}
                      className="sync-logs__scenario-breakdown-row"
                      style={{ borderLeftColor: s.info.color.text }}
                    >
                      <ScenarioBadge scenario={s} />
                      <span className="sync-logs__scenario-breakdown-desc">{s.info.description}</span>
                    </div>
                  ))}
                </div>
                <p className="sync-logs__detail-note">
                  Row-level record IDs are only available for failed records (see Error Details) — the
                  rest is derived from the run's aggregate counts.
                </p>
              </section>
            )}

            {activeTab === "errors" && (
              <section className="sync-logs__detail-section">
                <h4>
                  <AlertTriangle size={15} /> Error Details
                </h4>
                {selectedErrorEntries.length === 0 ? (
                  <div className="sync-logs__empty-state">
                    <CheckCircle2 size={20} />
                    No errors were recorded for this sync run.
                  </div>
                ) : (
                  selectedErrorEntries.map((entry, idx) => {
                    const code = classifyErrorText(entry.text);
                    const info = SCENARIO_CATALOG[code];
                    return (
                      <div key={idx} className="sync-logs__error-entry" style={{ borderLeftColor: info.color.text }}>
                        <div className="sync-logs__error-entry-head">
                          <ScenarioBadge scenario={{ code, info, count: 1, guessed: true }} showCount={false} />
                          {entry.recordId && (
                            <span className="sync-logs__error-entry-id">Record {entry.recordId}</span>
                          )}
                        </div>
                        <pre className="sync-logs__error-block">{entry.text}</pre>
                      </div>
                    );
                  })
                )}
              </section>
            )}
          </div>

          <div className="sync-logs__offcanvas-footer">
            <span className="sync-logs__offcanvas-footnote">
              <Info size={14} />
              {footnote}
            </span>
            {hasUnhappy && (
              <button
                type="button"
                className="sync-logs__retry-btn"
                onClick={handleRetryFromDetail}
                disabled={anySyncing || isViewUser}
                title={viewOnlyTitle}
              >
                <RefreshCw size={16} className={anySyncing ? "sync-logs__sync-icon--spinning" : ""} />
                Retry Sync
              </button>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
