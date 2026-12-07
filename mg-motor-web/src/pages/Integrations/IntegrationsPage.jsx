import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, AlertTriangle } from "lucide-react";
import { adminDashboardService } from "../../services/api/adminDashboardService";
import { ROUTES } from "../../constants/routes.constants";
// Single source of truth for what each Happy/Unhappy scenario code means —
// still owned by Overview.jsx (its path cards need it too), re-used here
// only for the error-type filter dropdown below.
import { SCENARIO_META } from "../Overview/scenarioMeta";
import PathBadge from "../../ui/PathBadge/PathBadge";
import TableSkeleton from "../../ui/Skeleton/TableSkeleton";
import Pagination from "../../ui/Pagination/Pagination";
import { Alert } from "../../ui/Alerts/Alerts";
import DatePicker from "../../ui/DatePicker/DatePicker";
import Dropdown from "../../ui/Dropdown/Dropdown";
import "./IntegrationsPage.css";
// panel-card styles live in Overview.css (pages load as separate chunks now).
import "../Overview/Overview.css";

/**
 * IntegrationsPage.jsx
 * -----------------------------------------------------------------------
 * The integration-error/details experience, moved here from Overview's
 * "Lead Exchange Overview" panel so the dashboard can stay a clean,
 * executive-level summary with just a "View Integration" entry point.
 * Nothing about the data or API calls changed — this is the exact same
 * DateRangeFilterBar + ErrorReportTable that used to render inline,
 * now with their own page and their own date-range/dealer filter state
 * (independent of Overview's, the same way every other admin page here
 * owns its own filters).
 */

const SEVERITY_META = {
  P1: { label: "Critical", tone: "danger" },
  P2: { label: "Warning", tone: "warning" },
  P3: { label: "Low", tone: "info" },
};

// Log status -> status-pill tone. SKIPPED: recorded but not applied at the
// dealer (e.g. dealer updates switched off). Anything else reads as a failure.
const LOG_STATUS_PILL = {
  SUCCESS: "success",
  SKIPPED: "pending",
};

function formatDateInput(date) {
  return date.toISOString().slice(0, 10);
}

/** Computes {from, to} (YYYY-MM-DD) for a preset key; null for 'custom'. */
function computePresetRange(key) {
  const now = new Date();
  const todayStr = formatDateInput(now);

  switch (key) {
    case "today":
      return { from: todayStr, to: todayStr };
    case "yesterday": {
      const y = new Date(now);
      y.setDate(y.getDate() - 1);
      const s = formatDateInput(y);
      return { from: s, to: s };
    }
    case "last7": {
      const start = new Date(now);
      start.setDate(start.getDate() - 6);
      return { from: formatDateInput(start), to: todayStr };
    }
    case "last30": {
      const start = new Date(now);
      start.setDate(start.getDate() - 29);
      return { from: formatDateInput(start), to: todayStr };
    }
    case "thisMonth": {
      const start = new Date(now.getFullYear(), now.getMonth(), 1);
      return { from: formatDateInput(start), to: todayStr };
    }
    default:
      return null; // 'custom' — caller keeps whatever the user typed
  }
}

const DATE_PRESETS = [
  { key: "today", label: "Today" },
  { key: "yesterday", label: "Yesterday" },
  { key: "last7", label: "Last 7 Days" },
  { key: "last30", label: "Last 30 Days" },
  { key: "thisMonth", label: "This Month" },
  { key: "custom", label: "Custom Range" },
];

/** Date range + dealer filter bar. Pure controlled UI — no data logic. */
function DateRangeFilterBar({ fromDate, toDate, dealerCode, dealers, preset, onChange, onApply, onReset }) {
  return (
    <div className="health-filterbar">
      <div className="health-filterbar__presets">
        {DATE_PRESETS.map((p) => (
          <button
            key={p.key}
            type="button"
            className={`health-filterbar__preset${preset === p.key ? " health-filterbar__preset--active" : ""}`}
            onClick={() => onChange({ preset: p.key })}
          >
            {p.label}
          </button>
        ))}
      </div>
      <div className="health-filterbar__row">
        <div className="health-filterbar__field">
          <span>From</span>
          <DatePicker
            value={fromDate || ""}
            max={toDate || undefined}
            onChange={(value) => onChange({ preset: "custom", fromDate: value })}
          />
        </div>
        <div className="health-filterbar__field">
          <span>To</span>
          <DatePicker
            value={toDate || ""}
            min={fromDate || undefined}
            onChange={(value) => onChange({ preset: "custom", toDate: value })}
          />
        </div>
        <div className="health-filterbar__field">
          <span>Dealer</span>
          <Dropdown
            ariaLabel="Dealer"
            value={dealerCode}
            onChange={(value) => onChange({ dealerCode: value })}
            options={[
              { value: "", label: "All Dealers" },
              ...dealers.map((d) => ({ value: d.dealer_code, label: `${d.dealer_code} — ${d.dealer_name}` })),
            ]}
          />
        </div>
        <div className="health-filterbar__actions">
          <button type="button" className="health-filterbar__apply" onClick={onApply}>Apply Filters</button>
          <button type="button" className="health-filterbar__reset" onClick={onReset}>Reset</button>
        </div>
      </div>
    </div>
  );
}

/**
 * Integration Errors report — paginated, filterable by dealer / error
 * type / status, fed by GET /admin/integration-logs. Reacts to the
 * parent date range + dealer filter, plus its own local filters.
 */
function ErrorReportTable({ fromDate, toDate, dealerCode, dealers }) {
  const [page, setPage] = useState(1);
  const [scenarioFilter, setScenarioFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [dealerFilter, setDealerFilter] = useState("");
  const [data, setData] = useState({ logs: [], total: 0, pageSize: 25 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Reset to page 1 whenever any filter changes, so a stale page number
  // never points past the end of a newly-narrowed result set.
  useEffect(() => { setPage(1); }, [fromDate, toDate, dealerCode, scenarioFilter, statusFilter, dealerFilter]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    adminDashboardService.getIntegrationLogs({
      fromDate,
      toDate,
      dealerCode: dealerFilter || dealerCode || undefined,
      scenarioCode: scenarioFilter || undefined,
      status: statusFilter || undefined,
      page,
      pageSize: 25,
    })
      .then((result) => { if (!cancelled) setData(result); })
      .catch((err) => { if (!cancelled) setError(err?.response?.data?.error || "Couldn't load the error report."); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [fromDate, toDate, dealerCode, dealerFilter, scenarioFilter, statusFilter, page]);

  const totalPages = Math.max(1, Math.ceil((data.total || 0) / (data.pageSize || 25)));

  return (
    <div className="panel-card integrations-page__report">
      <div className="panel-card__header">
        <h3>Integration Errors</h3>
        <div className="error-report__filters">
          <Dropdown
            ariaLabel="Filter by dealer"
            size="sm"
            value={dealerFilter}
            onChange={setDealerFilter}
            options={[
              { value: "", label: "All dealers" },
              ...dealers.map((d) => ({ value: d.dealer_code, label: d.dealer_code })),
            ]}
          />
          <Dropdown
            ariaLabel="Filter by error type"
            size="sm"
            value={scenarioFilter}
            onChange={setScenarioFilter}
            options={[
              { value: "", label: "All error types" },
              ...Object.keys(SCENARIO_META)
                .filter((k) => k.startsWith("Unhappy"))
                .map((name) => ({ value: name, label: name })),
            ]}
          />
          <Dropdown
            ariaLabel="Filter by status"
            size="sm"
            value={statusFilter}
            onChange={setStatusFilter}
            options={[
              { value: "", label: "Any status" },
              { value: "FAILED", label: "Failed" },
              { value: "SKIPPED", label: "Skipped" },
              { value: "SUCCESS", label: "Success" },
            ]}
          />
        </div>
      </div>

      {loading ? (
        <TableSkeleton columnCount={7} rowCount={8} />
      ) : error ? (
        <Alert variant="error" title="Couldn't load the error report">{error}</Alert>
      ) : data.logs.length === 0 ? (
        <p className="overview__empty-note">No integration activity found for the selected filters.</p>
      ) : (
        <>
          {/* A page is not the report: say how many events match in total. */}
          <p className="panel-card__meta error-report__scope">
            Showing {(page - 1) * (data.pageSize || 25) + 1}–{(page - 1) * (data.pageSize || 25) + data.logs.length} of{" "}
            {(data.total || 0).toLocaleString()} matching events (page {page} of {totalPages}). The total counts every
            matching event for these filters, not only this page.
          </p>
          <div className="integrations-page__table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Date/Time</th>
                  <th>Dealer</th>
                  <th>Lead</th>
                  <th>Integration</th>
                  <th>Error Type</th>
                  <th>Error Message</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {data.logs.map((log) => {
                  const severity = SEVERITY_META[log.priority] || null;
                  return (
                    <tr key={log.ROWID}>
                      <td className="mono">{log.date}</td>
                      <td>{log.dealerCode ? `${log.dealerCode}${log.dealerName ? ` — ${log.dealerName}` : ""}` : "—"}</td>
                      <td>{log.customerName || log.leadId || "—"}</td>
                      <td>{log.integration || "—"}</td>
                      <td>
                        {log.scenarioCode ? <PathBadge name={log.scenarioCode} /> : "—"}
                        {severity && (
                          <span className={`status-pill status-pill--${severity.tone}`} style={{ marginLeft: 6 }}>
                            {severity.label}
                          </span>
                        )}
                      </td>
                      <td>{log.errorMessage || "—"}</td>
                      <td>
                        <span className={`status-pill status-pill--${LOG_STATUS_PILL[log.status] || "danger"}`}>
                          {log.status || "—"}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <Pagination
            page={page}
            pageCount={totalPages}
            total={data.total || 0}
            noun="result"
            onPageChange={setPage}
          />
        </>
      )}
    </div>
  );
}

export default function IntegrationsPage() {
  const navigate = useNavigate();
  const [dealers, setDealers] = useState([]);
  const [preset, setPreset] = useState("last30");
  const initialRange = computePresetRange("last30");
  const [pendingFrom, setPendingFrom] = useState(initialRange.from);
  const [pendingTo, setPendingTo] = useState(initialRange.to);
  const [pendingDealer, setPendingDealer] = useState("");
  const [appliedFilters, setAppliedFilters] = useState({
    fromDate: initialRange.from,
    toDate: initialRange.to,
    dealerCode: "",
  });

  useEffect(() => {
    adminDashboardService.listDealers().then(setDealers).catch(() => setDealers([]));
  }, []);

  function handleFilterChange({ preset: newPreset, fromDate, toDate, dealerCode }) {
    if (newPreset) {
      setPreset(newPreset);
      const range = computePresetRange(newPreset);
      if (range) {
        setPendingFrom(range.from);
        setPendingTo(range.to);
      }
    }
    if (fromDate !== undefined) setPendingFrom(fromDate);
    if (toDate !== undefined) setPendingTo(toDate);
    if (dealerCode !== undefined) setPendingDealer(dealerCode);
  }

  function handleApply() {
    setAppliedFilters({ fromDate: pendingFrom, toDate: pendingTo, dealerCode: pendingDealer });
  }

  function handleReset() {
    const range = computePresetRange("last30");
    setPreset("last30");
    setPendingFrom(range.from);
    setPendingTo(range.to);
    setPendingDealer("");
    setAppliedFilters({ fromDate: range.from, toDate: range.to, dealerCode: "" });
  }

  return (
    <div className="integrations-page">
      <div className="integrations-page__header">
        <button type="button" className="integrations-page__back" onClick={() => navigate(ROUTES.DASHBOARD)}>
          <ArrowLeft size={15} />
          Back to Overview
        </button>
        <div className="integrations-page__title">
          <span className="integrations-page__icon">
            <AlertTriangle size={18} />
          </span>
          <div>
            <h1>Integration Monitoring</h1>
            <p>Detailed error report and activity for every dealer integration event.</p>
          </div>
        </div>
      </div>

      <div className="panel-card integrations-page__filters">
        <div className="panel-card__header">
          <h3>Filters</h3>
          <span className="panel-card__meta">
            {appliedFilters.fromDate} → {appliedFilters.toDate}
            {appliedFilters.dealerCode ? ` · ${appliedFilters.dealerCode}` : ""}
          </span>
        </div>
        <DateRangeFilterBar
          fromDate={pendingFrom}
          toDate={pendingTo}
          dealerCode={pendingDealer}
          dealers={dealers}
          preset={preset}
          onChange={handleFilterChange}
          onApply={handleApply}
          onReset={handleReset}
        />
      </div>

      <ErrorReportTable
        fromDate={appliedFilters.fromDate}
        toDate={appliedFilters.toDate}
        dealerCode={appliedFilters.dealerCode}
        dealers={dealers}
      />
    </div>
  );
}
