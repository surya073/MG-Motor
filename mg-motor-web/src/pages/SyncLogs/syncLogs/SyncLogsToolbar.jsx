import Dropdown from "../../../ui/Dropdown/Dropdown";
import Skeleton from "../../../ui/Skeleton/Skeleton";
import { PATH_FILTER_OPTIONS, SYNC_TYPE_OPTIONS } from "./constants";
import { Building2, Car, Frown, RefreshCw, Smile, X } from "lucide-react";

/**
 * SyncLogsToolbar.jsx
 * -----------------------------------------------------------------------
 * Outcome tabs (All / Happy / Unhappy with counts), Sync dealers / Sync leads
 * buttons, and the search + filter row.
 */

export function SyncLogsToolbar({ crm }) {
  const {
    anySyncing,
    clearFilters,
    handlePathFilterChange,
    handleScenarioFilterChange,
    handleSearchChange,
    handleStatusChange,
    handleSyncDealers,
    handleSyncLeads,
    handleTriggeredByChange,
    handleTypeChange,
    hasActiveFilters,
    isViewUser,
    loading,
    logs,
    pathCounts,
    pathFilter,
    scenarioFilter,
    scenarioOptions,
    search,
    statusFilter,
    statusOptions,
    syncingDealers,
    syncingLeads,
    triggeredByFilter,
    triggeredByOptions,
    typeFilter,
    viewOnlyTitle,
  } = crm;
  return (
    <>
      <div className="sync-logs__toolbar">
        <div className="sync-logs__header">
          <div className="sync-logs__path-toggle" role="tablist" aria-label="Filter by outcome">
            {PATH_FILTER_OPTIONS.map((option) => {
              const count =
                option.value === "happy"
                  ? pathCounts.happy
                  : option.value === "unhappy"
                  ? pathCounts.unhappy
                  : logs.length;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="tab"
                  aria-selected={pathFilter === option.value}
                  className={`sync-logs__path-pill sync-logs__path-pill--${option.value} ${
                    pathFilter === option.value ? "sync-logs__path-pill--active" : ""
                  }`}
                  onClick={() => handlePathFilterChange(option.value)}
                >
                  {option.value === "happy" && <Smile size={15} />}
                  {option.value === "unhappy" && <Frown size={15} />}
                  {option.label}
                  <span className="sync-logs__path-pill-count">
                    {loading && logs.length === 0 ? <Skeleton width={14} height={10} radius="var(--radius-full)" /> : count}
                  </span>
                </button>
              );
            })}
          </div>
          <div className="sync-logs__actions">
            <button
              type="button"
              className="sync-logs__sync-btn sync-logs__sync-btn--dealers"
              onClick={handleSyncDealers}
              disabled={anySyncing || isViewUser}
              title={viewOnlyTitle}
            >
              {syncingDealers ? (
                <RefreshCw size={16} strokeWidth={2.5} className="sync-logs__sync-icon--spinning" />
              ) : (
                <Building2 size={16} strokeWidth={2} />
              )}
              {syncingDealers ? "Syncing…" : "Sync dealers"}
            </button>
            <button
              type="button"
              className="sync-logs__sync-btn sync-logs__sync-btn--leads"
              onClick={handleSyncLeads}
              disabled={anySyncing || isViewUser}
              title={viewOnlyTitle}
            >
              {syncingLeads ? (
                <RefreshCw size={16} strokeWidth={2.5} className="sync-logs__sync-icon--spinning" />
              ) : (
                <Car size={16} strokeWidth={2} />
              )}
              {syncingLeads ? "Syncing…" : "Sync leads"}
            </button>
          </div>
        </div>

        <div className="sync-logs__filters">
          <div className="sync-logs__search">
            <input
              value={search}
              onChange={(event) => handleSearchChange(event.target.value)}
              placeholder="Search by type, trigger, status, or who ran it…"
            />
            {search && (
              <button
                type="button"
                className="sync-logs__search-clear"
                onClick={() => handleSearchChange("")}
                aria-label="Clear search"
              >
                <X size={13} />
              </button>
            )}
          </div>

          <Dropdown
            ariaLabel="Filter by scenario"
            value={scenarioFilter}
            onChange={handleScenarioFilterChange}
            options={scenarioOptions}
          />

          <Dropdown
            ariaLabel="Filter by sync type"
            value={typeFilter}
            onChange={handleTypeChange}
            options={SYNC_TYPE_OPTIONS}
          />

          <Dropdown
            ariaLabel="Filter by status"
            value={statusFilter}
            onChange={handleStatusChange}
            options={statusOptions}
          />

          <Dropdown
            ariaLabel="Filter by triggered by"
            value={triggeredByFilter}
            onChange={handleTriggeredByChange}
            options={triggeredByOptions}
          />

          {hasActiveFilters && (
            <button type="button" className="sync-logs__clear-filters" onClick={clearFilters}>
              Clear filters
            </button>
          )}
        </div>
      </div>
    </>
  );
}
