import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import {
  LayoutGrid,
  List,
  Store,
  Car,
  CarFront,
  Megaphone,
  Phone,
  Mail,
  Calendar,
  Eye,
  RefreshCw,
  AlertTriangle,
  Smile,
  Frown,
} from "lucide-react";
import { adminDashboardService } from "../../services/api/adminDashboardService";
import { createSingleFlight, startVisiblePolling } from "../../utils/visiblePolling";
import { isValidAustralianMobile } from "../../utils/mobileValidation";
import { syncLeadsService } from "../../services/api/syncService";
import Table from "../../ui/Table/Table";
import Badge from "../../ui/Badge/Badge";
import Dropdown from "../../ui/Dropdown/Dropdown";
import useUrlSearch from "../../hooks/useUrlSearch";
import Skeleton from "../../ui/Skeleton/Skeleton";
import Pagination from "../../ui/Pagination/Pagination";
import { DetailSkeleton } from "../../ui/Skeleton/PageSkeletons";
import PathBadge from "../../ui/PathBadge/PathBadge";
import LeadDetailView from "./LeadDetailView";
import EmptyState from "../../common/EmptyState/EmptyState";
import OutOfOrderEventsOffcanvas from "./components/OutOfOrderEventsOffcanvas";
import PathEmptyState from "./components/PathEmptyState";
import { Alert, useAlerts } from "../../ui/Alerts/Alerts";
import { ROUTES } from "../../constants/routes.constants";
import { useAuth } from "../../contexts/AuthContext";
import { APP_ROLES } from "../../constants/auth.constants";
import "./LeadExchangePage.css";

const PAGE_SIZE_OPTIONS = [5, 10, 20, 50];

// Card view shows a grid of up to 4 columns, so its page sizes are multiples
// of 12 (divisible by 1, 2, 3 and 4): every row on a full page is complete,
// instead of ending with a lone card. Table view keeps its own sizes.
const CARD_PAGE_SIZE_OPTIONS = [12, 24, 48];
const nearestSize = (sizes, value) =>
  sizes.reduce((best, n) => (Math.abs(n - value) < Math.abs(best - value) ? n : best), sizes[0]);

const VIEW_STORAGE_KEY = "leadExchange:view";

const STATUS_TONES = {
  "Not Contacted": "neutral",
  "Follow-up 1": "info",
  "Follow-up 2": "info",
  Contacted: "info",
  "Contact in Future": "warning",
  "In Progress": "warning",
  Converted: "success",
  "Not Qualified": "danger",
  Dropped: "danger",
  Lost: "danger",
  "Lost Lead": "danger",
  Rejected: "danger",
  "Dealer Unavailable": "danger",
  "Unattended Alert": "danger",
};

// Lead-card grid view only: a distinct color per real MG lead status (not
// just the ~5 tone buckets STATUS_TONES above groups them into, which is
// still used everywhere else — the table view, filters, etc.). Drives both
// the card's top status banner and its bottom accent border, so the two
// stay visually tied to the same status.
const STATUS_BANNER_COLORS = {
  "Not Contacted": "#64748B",
  "Update Pending": "#F59E0B",
  "Follow-up 1": "#2F6FED",
  "Follow-up 2": "#6366F1",
  Contacted: "#06B6D4",
  "Attempted to Contact": "#14B8A6",
  "Contact in Future": "#8B5CF6",
  "Pre-Qualified": "#10B981",
  "Not Qualified": "#DC2626",
  Dropped: "#EA580C",
  Lost: "#B91C1C",
  "Lost Lead": "#991B1B",
  "Dealer Unavailable": "#D97706",
  "Unattended Alert": "#DB2777",
  "Junk Lead": "#4B5563",
  "In Progress": "#3B82F6",
  Converted: "#16A34A",
  Rejected: "#EF4444",
};
const STATUS_BANNER_REMOVED_COLOR = "#991B1B";
const STATUS_BANNER_DEFAULT_COLOR = "#9CA3AF";

// Commercial outcomes such as Lost / Dropped / Not Qualified are valid
// Happy 2 status synchronisations. Only integration holds/failures and
// an explicit spam/junk rejection belong on the Unhappy side.
const UNHAPPY_LEAD_STATUSES = new Set([
  "Rejected",
  "Junk",
  "Junk Lead",
  "Spam",
  "Dealer Unavailable",
  "Unattended Alert",
]);

const UNHAPPY_SYNC_STATUSES = new Set([
  "VALIDATION_HOLD",
  "CONSENT_HOLD",
  "ROUTING_HOLD",
  "DELIVERY_FAILED",
  "FAILED_CRITICAL",
  "SLA_BREACH",
  "HELD",
  "RETRY_EXHAUSTED",
  "ACK_UNRESOLVED",
]);

// A lead can be classified Unhappy purely from sync_status/lead_status when
// the stored scenario name has not been mirrored onto the row yet. Without
// this map those leads appeared in the Unhappy filter with no indication of
// WHICH path they were on, which is the first thing anyone asks.
const SYNC_STATUS_TO_PATH = {
  CONSENT_HOLD: "Unhappy 8",
  VALIDATION_HOLD: "Unhappy 2",
  ROUTING_HOLD: "Unhappy 5",
  DELIVERY_FAILED: "Unhappy 1",
  FAILED: "Unhappy 1",
  RETRY_EXHAUSTED: "Unhappy 1",
  FAILED_CRITICAL: "Unhappy 3",
  SLA_BREACH: "Unhappy 10",
  HELD: "Unhappy 4",
  RECONCILE_MISMATCH: "Unhappy 11",
  ACK_UNRESOLVED: "Unhappy 11",
  DUPLICATE_LINKED: "Happy 3",
};

const LEAD_STATUS_TO_PATH = {
  "Unattended Alert": "Unhappy 10",
  "Dealer Unavailable": "Unhappy 3",
  "Junk Lead": "Unhappy 9",
  Junk: "Unhappy 9",
  Spam: "Unhappy 9",
  Rejected: "Unhappy 9",
};

const classifyLeadWithDuplicate = (lead) => {
  const storedPath = (lead.happy_unhappy_path_name || "").trim();
  const isDuplicate = lead.sync_status === "DUPLICATE_LINKED" || storedPath === "Happy 3";
  if (isDuplicate) {
    return { path: "happy", number: 3, isDuplicate: true, label: "Happy 3" };
  }

  const unhappy =
    /^Unhappy\s+/i.test(storedPath) ||
    UNHAPPY_SYNC_STATUSES.has(lead.sync_status) ||
    UNHAPPY_LEAD_STATUSES.has(lead.lead_status);

  // Prefer what the backend recorded; fall back to whatever the lead's
  // current hold state implies, so a card is never left unlabelled.
  const label =
    (/^(Happy|Unhappy)\s+\d+$/i.test(storedPath) && storedPath) ||
    SYNC_STATUS_TO_PATH[lead.sync_status] ||
    LEAD_STATUS_TO_PATH[lead.lead_status] ||
    (unhappy ? "Unhappy" : "");

  return { path: unhappy ? "unhappy" : "happy", isDuplicate: false, label };
};

const PATH_FILTER_OPTIONS = [
  { value: "all", label: "All leads" },
  { value: "happy", label: "Happy" },
  { value: "unhappy", label: "Unhappy" },
];

// Sorts "Happy 1".."Happy 5" then "Unhappy 1".."Unhappy 12" in scenario
// number order — a plain alpha sort would put "Unhappy 10" before
// "Unhappy 2", since it compares strings.
function compareScenarioLabels(a, b) {
  const parse = (label) => {
    const match = /^(Happy|Unhappy)\s+(\d+)$/i.exec(label || "");
    return match ? { type: match[1].toLowerCase(), num: Number(match[2]) } : { type: "zzz", num: 0 };
  };
  const pa = parse(a);
  const pb = parse(b);
  if (pa.type !== pb.type) return pa.type === "happy" ? -1 : 1;
  return pa.num - pb.num;
}

const ALL_COLUMNS = [
  { key: "customer_name", label: "Customer", defaultVisible: true },
  { key: "dealer_name", label: "Dealer", defaultVisible: true },
  { key: "dealer_code", label: "Dealer code", defaultVisible: false },
  { key: "vehicle_model", label: "Vehicle", defaultVisible: true },
  { key: "lead_source", label: "Source", defaultVisible: true },
  { key: "lead_status", label: "Status", defaultVisible: true },
  { key: "mobile_number", label: "Mobile", defaultVisible: false },
  { key: "email_address", label: "Email", defaultVisible: false },
  { key: "assigned_date", label: "Assigned", defaultVisible: false },
  { key: "last_status_update", label: "Last update", defaultVisible: false },
  { key: "dealer_crm_record_id", label: "Dealer CRM Record ID", defaultVisible: false },
];

function cellText(value) {
  return value && String(value).trim() ? value : "—";
}

function initialsFor(name) {
  if (!name) return "?";
  const parts = name.trim().split(/\s+/);
  return parts.length === 1
    ? parts[0].charAt(0).toUpperCase()
    : (parts[0].charAt(0) + parts[parts.length - 1].charAt(0)).toUpperCase();
}

/** Skeleton placeholder matching the real lead-card's structure, shown
 * in place of "Loading…" text while the grid view's first fetch is in
 * flight — keeps the layout's shape stable instead of collapsing to a
 * single line of text. */
function LeadCardSkeleton() {
  return (
    <div className="lead-card lead-card--skeleton">
      <div className="lead-card__header">
        <Skeleton width={44} height={44} radius="50%" />
        <div className="lead-card__heading">
          <Skeleton width={130} height={14} />
          <div style={{ marginTop: 6 }}>
            <Skeleton width={90} height={11} />
          </div>
        </div>
        <Skeleton width={70} height={22} radius="var(--radius-full)" />
      </div>
      <div className="lead-card__chips">
        <Skeleton width={64} height={20} radius="var(--radius-full)" />
        <Skeleton width={84} height={20} radius="var(--radius-full)" />
      </div>
      <div className="lead-card__section">
        {Array.from({ length: 2 }).map((_, i) => (
          <div className="lead-card__row" key={`c${i}`}>
            <Skeleton width={14} height={14} radius="50%" />
            <Skeleton width={150} height={12} />
          </div>
        ))}
      </div>
      <div className="lead-card__section">
        {Array.from({ length: 2 }).map((_, i) => (
          <div className="lead-card__row" key={`v${i}`}>
            <Skeleton width={14} height={14} radius="50%" />
            <Skeleton width={150} height={12} />
          </div>
        ))}
      </div>
      <div className="lead-card__footer">
        <Skeleton width={100} height={12} />
        <Skeleton width={90} height={26} radius="var(--radius-full)" />
      </div>
    </div>
  );
}

export default function LeadExchangePage() {
  const { showAlert } = useAlerts();
  const { leadId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();
  const isViewUser = user?.appRole === APP_ROLES.VIEW_USER;
  const viewOnlyTitle = isViewUser ? "View-only access" : undefined;

  // `leads` is only the CURRENT PAGE, already filtered and sorted by the
  // server; `total` and `facets` describe the whole matching set.
  const [leads, setLeads] = useState([]);
  const [total, setTotal] = useState(0);
  const [facets, setFacets] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [syncing, setSyncing] = useState(false);

  // Persisted across refresh — a reload should land back on whichever
  // view (grid/list) the user last had open, not silently reset to grid.
  const [view, setView] = useState(() => {
    if (typeof window === "undefined") return "grid";
    return localStorage.getItem(VIEW_STORAGE_KEY) || "grid";
  });

  const [search, setSearch] = useState("");
  useUrlSearch(setSearch); // ?search= from the navbar search
  const [statusFilter, setStatusFilter] = useState("");
  const [dealerFilter, setDealerFilter] = useState("");
  const [crmFilter, setCrmFilter] = useState("");
  const [pathFilter, setPathFilter] = useState("all");
  // Arriving from an Overview path card (?scenario=Unhappy%203) lands here
  // already narrowed to that exact scenario, on top of the broader
  // Happy/Unhappy toggle above.
  const [scenarioFilter, setScenarioFilter] = useState(
    () => new URLSearchParams(location.search).get("scenario") || ""
  );
  const [showRemoved, setShowRemoved] = useState(true);
  const [sortBy, setSortBy] = useState("recent"); // "recent" | "alpha"
  const [pageIndex, setPageIndex] = useState(0);
  const [pageSize, setPageSize] = useState(() => (view === "grid" ? CARD_PAGE_SIZE_OPTIONS[0] : 10));

  // The lead being viewed in detail is derived entirely from the :leadId
  // route param, not local/localStorage state — so a browser refresh on
  // /lead-exchange/:leadId re-resolves the same lead from the URL, and
  // navigating to the bare /lead-exchange list (e.g. via the sidebar) can
  // never leave a stale detail view showing, since there is no id to match.
  // The list only holds one page, so a lead that is not on it is fetched by
  // id from the server.
  const [fetchedDetail, setFetchedDetail] = useState({ id: null, lead: null, done: false });
  const detail = useMemo(() => {
    if (!leadId) return null;
    const fetched = fetchedDetail.id === leadId ? fetchedDetail.lead : null;
    const fromList =
      leads.find((l) => String(l.ROWID) === String(leadId)) ||
      leads.find((l) => l.crm_record_id && String(l.crm_record_id) === String(leadId)) ||
      null;
    // The list row opens the page at once; the fetched lead adds what only the detail
    // endpoint has (Connected CRM, Test Drive Date, Closed Date) and wins where both exist.
    if (fromList && fetched) return { ...fromList, ...fetched };
    return fromList || fetched;
  }, [leadId, leads, fetchedDetail]);
  const detailNotFound = Boolean(leadId) && fetchedDetail.id === leadId && fetchedDetail.done && !detail;

  useEffect(() => {
    if (!leadId) return undefined;
    let cancelled = false;
    adminDashboardService
      .getLead(leadId)
      .then((lead) => !cancelled && setFetchedDetail({ id: leadId, lead, done: true }))
      .catch(() => !cancelled && setFetchedDetail({ id: leadId, lead: null, done: true }));
    return () => {
      cancelled = true;
    };
  }, [leadId]);

  const [visibleColumns, setVisibleColumns] = useState(() =>
    Object.fromEntries(ALL_COLUMNS.map((c) => [c.key, c.defaultVisible]))
  );
  const [columnMenuOpen, setColumnMenuOpen] = useState(false);
  const columnMenuRef = useRef(null);

  // Search is sent to the server, so wait for a pause in typing instead of
  // querying on every keystroke.
  const [debouncedSearch, setDebouncedSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  // Only the newest request may update the page: a slow earlier response
  // must never overwrite the result of a later filter/page change.
  const requestSeq = useRef(0);

  // Loads the page described by the current filters, sort and page. Facets
  // (dropdown options, Happy/Unhappy counts) are global, so they are fetched
  // on the first load and on an explicit refresh / sync, not on every page.
  const loadLeads = async ({ refreshFacets = false } = {}) => {
    const seq = ++requestSeq.current;
    setLoading(true);
    setLoadError(null);
    try {
      const result = await adminDashboardService.listLeadsPage({
        page: pageIndex + 1,
        pageSize,
        search: debouncedSearch,
        status: statusFilter,
        dealerCode: dealerFilter,
        crm: crmFilter,
        path: pathFilter,
        scenario: scenarioFilter,
        showRemoved,
        sortBy,
        includeFacets: refreshFacets || !facets,
        freshFacets: refreshFacets ? true : undefined,
      });
      if (seq !== requestSeq.current) return;

      const { total: matching, totalPages } = result.pagination;
      if (result.leads.length === 0 && matching > 0 && pageIndex > 0) {
        // The page no longer exists (e.g. leads were removed): step back.
        setPageIndex(Math.max(0, totalPages - 1));
        return;
      }
      setLeads(result.leads);
      setTotal(matching);
      if (result.facets) setFacets(result.facets);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      const message = err?.response?.data?.error || "Couldn't load leads. Try again.";
      setLoadError(message);
      showAlert("error", message, { title: "Load failed" });
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  };

  useEffect(() => {
    loadLeads();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageIndex, pageSize, debouncedSearch, statusFilter, dealerFilter, crmFilter, pathFilter, scenarioFilter, showRemoved, sortBy]);

  useEffect(() => {
    if (!columnMenuOpen) return undefined;
    const handleClickOutside = (event) => {
      if (columnMenuRef.current && !columnMenuRef.current.contains(event.target)) {
        setColumnMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [columnMenuOpen]);

  const handleSync = async () => {
    setSyncing(true);
    try {
      const result = await syncLeadsService();
      const removedNote = result.recordsRemoved ? `, ${result.recordsRemoved} removed` : "";
      showAlert(
        "success",
        `${result.recordsInserted} new, ${result.recordsUpdated} updated${removedNote}.`,
        {
          title: "Sync complete",
        }
      );
      await loadLeads({ refreshFacets: true });
    } catch (err) {
      showAlert("error", err?.response?.data?.error || "Sync failed. Try again.", {
        title: "Sync failed",
      });
    } finally {
      setSyncing(false);
    }
  };

  const openDetail = (row) => {
    if (!row?.ROWID) return;
    navigate(`${ROUTES.LEAD_EXCHANGE}/${row.ROWID}`);
  };

  const closeDetail = () => {
    navigate(ROUTES.LEAD_EXCHANGE);
  };

  // After an admin action on the open lead (link / retry delivery), reload the
  // list and the lead itself, since it may not be on the current page.
  const refreshDetail = async () => {
    await loadLeads({ refreshFacets: true });
    if (leadId) {
      // Only a 404 means the lead is gone. Any other failure leaves the lead on screen and
      // is reported to the caller (the Refresh button shows it), instead of turning the page
      // into "Lead not found".
      let lead;
      try {
        lead = await adminDashboardService.getLead(leadId);
      } catch (err) {
        if (err?.response?.status !== 404) throw err;
        lead = null;
      }
      setFetchedDetail({ id: leadId, lead, done: true });
    }
  };

  const changeView = (next) => {
    setView(next);
    localStorage.setItem(VIEW_STORAGE_KEY, next);
    // Keep the page size valid for the view being switched to.
    const sizes = next === "grid" ? CARD_PAGE_SIZE_OPTIONS : PAGE_SIZE_OPTIONS;
    if (!sizes.includes(pageSize)) setPageSize(nearestSize(sizes, pageSize));
    setPageIndex(0);
  };

  // Filter options are global (not just this page), supplied by the server.
  const statuses = useMemo(() => facets?.statuses || [], [facets]);
  const dealerOptions = useMemo(
    () => (facets?.dealers || []).map((d) => [d.code, d.name]),
    [facets]
  );

  const statusDropdownOptions = useMemo(
    () => [{ value: "", label: "All statuses" }, ...statuses.map((s) => ({ value: s, label: s }))],
    [statuses]
  );

  const dealerDropdownOptions = useMemo(
    () => [
      { value: "", label: "All dealers" },
      ...dealerOptions.map(([code, name]) => ({ value: code, label: name })),
    ],
    [dealerOptions]
  );

  // Connected CRM of the lead's dealer (Fusion SD, Dealer Studio, AutoPlay, ...),
  // from the CRMs of dealers that have leads.
  const crmDropdownOptions = useMemo(
    () => [{ value: "", label: "All CRMs" }, ...(facets?.crms || []).map((crm) => ({ value: crm, label: crm }))],
    [facets]
  );

  // Specific-scenario filter options, derived from whichever scenario
  // labels actually appear among the loaded leads (same pattern as
  // statusDropdownOptions/dealerDropdownOptions above) — never a
  // hardcoded list, so it can't offer a scenario with zero matching leads.
  const scenarioDropdownOptions = useMemo(() => {
    const labels = new Set(facets?.scenarios || []);
    // A path reached from an Overview card may have no leads at all — keep
    // it selectable so the dropdown still shows what is being filtered.
    if (scenarioFilter) labels.add(scenarioFilter);
    return [
      { value: "", label: "All paths" },
      ...[...labels].sort(compareScenarioLabels).map((label) => ({ value: label, label })),
    ];
  }, [facets, scenarioFilter]);

  const sortDropdownOptions = useMemo(
    () => [
      { value: "recent", label: "Recently added / updated" },
      { value: "alpha", label: "Alphabetical (A–Z)" },
    ],
    []
  );


  // Counts for the toggle labels, computed pre-pathFilter so switching
  // segments doesn't make its own count disappear.
  const pathCounts = facets?.pathCounts || { happy: 0, unhappy: 0 };
  const totalLeadCount = facets?.total ?? total;

  // Search, filters and sort run on the server before paging, so the page
  // the server returned is exactly what is shown.
  const pageRows = leads;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const currentPage = Math.min(pageIndex, pageCount - 1);

  const resetPage = () => setPageIndex(0);

  const handleStatusChange = (value) => {
    setStatusFilter(value);
    resetPage();
  };

  const handleDealerChange = (value) => {
    setDealerFilter(value);
    resetPage();
  };

  const handleCrmChange = (value) => {
    setCrmFilter(value);
    resetPage();
  };

  const handlePathFilterChange = (value) => {
    setPathFilter(value);
    resetPage();
  };

  const handleScenarioFilterChange = (value) => {
    setScenarioFilter(value);
    resetPage();
  };

  // A Happy/Unhappy path (e.g. from an Overview card) with no leads at all:
  // show the friendly path-specific empty state, but only when nothing else
  // (search, status, dealer) is what emptied the list.
  const pathFilterActive = Boolean(scenarioFilter) || pathFilter !== "all";
  const showPathEmpty =
    !loading &&
    total === 0 &&
    pathFilterActive &&
    !search.trim() &&
    !statusFilter &&
    !dealerFilter &&
    !crmFilter;

  const clearPathFilters = () => {
    setScenarioFilter("");
    setPathFilter("all");
    resetPage();
  };

  const handleSortChange = (value) => {
    setSortBy(value);
    resetPage();
  };

  const handlePageSizeChange = (value) => {
    setPageSize(Number(value));
    resetPage();
  };

  const toggleColumn = (key) => {
    setVisibleColumns((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const dimmed = (row, content) => (
    <span className={row.sync_status === "Removed" ? "lead-exchange__cell--removed" : ""}>
      {content}
    </span>
  );

  // UI-only flag: an invalid/non-Australian mobile number is never blocked
  // from the dealer CRM push or the normal Happy Path — it's just
  // highlighted here so an operator can follow up if needed.
  const mobileWarning = (mobileNumber) =>
    mobileNumber && !isValidAustralianMobile(mobileNumber) ? (
      <AlertTriangle
        size={13}
        className="lead-exchange__mobile-warning"
        title="Invalid Australian mobile number"
      />
    ) : null;

  const columnRenderers = {
    customer_name: (row) => dimmed(row, row.customer_name),
    dealer_name: (row) => dimmed(row, row.dealer_name),
    dealer_code: (row) => dimmed(row, row.dealer_code),
    vehicle_model: (row) => dimmed(row, cellText(row.vehicle_model)),
    lead_source: (row) => dimmed(row, cellText(row.lead_source)),
    lead_status: (row) =>
      row.sync_status === "Removed" ? (
        <Badge tone="danger">Removed</Badge>
      ) : (
        <Badge tone={STATUS_TONES[row.lead_status] || "neutral"}>{row.lead_status || "—"}</Badge>
      ),
    mobile_number: (row) =>
      dimmed(
        row,
        row.mobile_number ? (
          <span className="lead-exchange__contact-cell">
            <a
              href={`tel:${row.mobile_number}`}
              className="lead-exchange__contact-link"
              onClick={(e) => e.stopPropagation()}
            >
              {row.mobile_number}
            </a>
            {mobileWarning(row.mobile_number)}
          </span>
        ) : (
          "—"
        )
      ),
    email_address: (row) =>
      dimmed(
        row,
        row.email_address ? (
          <a
            href={`mailto:${row.email_address}`}
            className="lead-exchange__contact-link"
            onClick={(e) => e.stopPropagation()}
          >
            {row.email_address}
          </a>
        ) : (
          "—"
        )
      ),
    assigned_date: (row) => dimmed(row, cellText(row.assigned_date)),
    last_status_update: (row) => dimmed(row, cellText(row.last_status_update)),
    dealer_crm_record_id: (row) =>
      dimmed(
        row,
        row.dealer_crm_record_id ? (
          <span className="lead-exchange__dealer-confirmed">{row.dealer_crm_record_id}</span>
        ) : (
          "Not yet confirmed"
        )
      ),
  };

  const columns = [
    ...ALL_COLUMNS.filter((c) => visibleColumns[c.key]).map((c) => ({
      key: c.key,
      label: c.label,
      render: columnRenderers[c.key],
    })),
    {
      key: "actions",
      label: "",
      render: (row) => (
        <button className="lead-exchange__row-action" onClick={() => openDetail(row)}>
          View
        </button>
      ),
    },
  ];

  return (
    <div className="lead-exchange">
      {leadId ? (
        <div className="lead-exchange__panel" key="detail">
          {detail ? (
            <LeadDetailView lead={detail} onBack={closeDetail} onLeadChanged={refreshDetail} />
          ) : detailNotFound ? (
            <EmptyState
              title="Lead not found"
              description="This lead may have been removed, or the link is no longer valid."
              action={
                <button type="button" className="lead-exchange__refresh-btn" onClick={closeDetail}>
                  Back to Leads
                </button>
              }
            />
          ) : (
            <DetailSkeleton />
          )}
        </div>
      ) : (
        <div className="lead-exchange__panel" key="list">
          {loadError && (
            <Alert
              variant="error"
              action={{ label: "Retry", onClick: () => loadLeads({ refreshFacets: true }) }}
              onClose={() => setLoadError(null)}
            >
              {loadError}
            </Alert>
          )}

          <div className="lead-exchange__toolbar">
          <div className="lead-exchange__header">
            <div className="lead-exchange__path-toggle" role="tablist" aria-label="Filter by outcome">
              {PATH_FILTER_OPTIONS.map((option) => {
                const count =
                  option.value === "happy"
                    ? pathCounts.happy
                    : option.value === "unhappy"
                      ? pathCounts.unhappy
                      : totalLeadCount;
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="tab"
                    aria-selected={pathFilter === option.value}
                    className={`lead-exchange__path-pill lead-exchange__path-pill--${option.value} ${
                      pathFilter === option.value ? "lead-exchange__path-pill--active" : ""
                    }`}
                    onClick={() => handlePathFilterChange(option.value)}
                  >
                    {option.value === "happy" && <Smile size={15} />}
                    {option.value === "unhappy" && <Frown size={15} />}
                    {option.label}
                    <span className="lead-exchange__path-pill-count">
                      {/* No counts yet on first load: a placeholder, not a misleading 0. */}
                      {loading && !facets ? <Skeleton width={14} height={10} radius="var(--radius-full)" /> : count}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="lead-exchange__header-actions">
              <button
                className={`lead-exchange__refresh-btn ${loading ? "lead-exchange__refresh-btn--spinning" : ""}`}
                onClick={() => loadLeads({ refreshFacets: true })}
                disabled={loading || syncing}
                aria-label="Refresh leads"
                title="Reload the lead list — recently added or updated leads show first"
              >
                <RefreshCw size={16} strokeWidth={2} />
                Refresh
              </button>
              <button
                className={`lead-exchange__refresh-btn ${syncing ? "lead-exchange__refresh-btn--spinning" : ""}`}
                onClick={handleSync}
                disabled={syncing || isViewUser}
                aria-label="Sync leads"
                title={viewOnlyTitle || "Pull the latest leads from the CRM, then refresh the list"}
              >
                <RefreshCw size={16} strokeWidth={2} />
                {syncing ? "Syncing…" : "Sync now"}
              </button>
            </div>
          </div>

            <div className="lead-exchange__filters">
              <div className="lead-exchange__filters-main">
              <div className="lead-exchange__search">
                <input
                  value={search}
                  onChange={(event) => {
                    setSearch(event.target.value);
                    resetPage();
                  }}
                  placeholder="Search by customer, Zoho ID, MG Enquiry ID, dealer, email, mobile or vehicle…"
                />
              </div>
              <Dropdown
                ariaLabel="Filter by status"
                value={statusFilter}
                onChange={handleStatusChange}
                options={statusDropdownOptions}
              />

              <Dropdown
                ariaLabel="Filter by dealer"
                value={dealerFilter}
                onChange={handleDealerChange}
                options={dealerDropdownOptions}
              />

              <Dropdown
                ariaLabel="Filter by connected CRM"
                value={crmFilter}
                onChange={handleCrmChange}
                options={crmDropdownOptions}
              />

              <Dropdown
                ariaLabel="Filter by Happy/Unhappy path"
                value={scenarioFilter}
                onChange={handleScenarioFilterChange}
                options={scenarioDropdownOptions}
              />

              <Dropdown
                ariaLabel="Sort leads"
                value={sortBy}
                onChange={handleSortChange}
                options={sortDropdownOptions}
              />
              </div>

              <div className="lead-exchange__filters-foot">
              <label className="lead-exchange__switch">
                <input
                  type="checkbox"
                  checked={showRemoved}
                  onChange={(event) => {
                    setShowRemoved(event.target.checked);
                    resetPage();
                  }}
                />
                <span className="lead-exchange__switch-track">
                  <span className="lead-exchange__switch-thumb" />
                </span>
                Show removed
              </label>
                <div className="lead-exchange__filters-foot-end">
              {/* Column visibility only applies to the list/table view —
                  the grid view's cards show a fixed field set, so this
                  control would do nothing there. */}
              {view === "list" && (
                <div className="lead-exchange__column-menu" ref={columnMenuRef}>
                  <button
                    type="button"
                    className="lead-exchange__column-toggle"
                    onClick={() => setColumnMenuOpen((open) => !open)}
                  >
                    Columns
                  </button>
                  {columnMenuOpen && (
                    <div className="lead-exchange__column-dropdown">
                      {ALL_COLUMNS.map((c) => (
                        <label key={c.key} className="lead-exchange__checkbox">
                          <input
                            type="checkbox"
                            checked={visibleColumns[c.key]}
                            onChange={() => toggleColumn(c.key)}
                          />
                          {c.label}
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              )}
              <div className="lead-exchange__view-toggle" role="group" aria-label="Switch view">
                <button
                  type="button"
                  className={view === "grid" ? "lead-exchange__view-btn--active" : ""}
                  onClick={() => changeView("grid")}
                  aria-label="Grid view"
                  aria-pressed={view === "grid"}
                  title="Grid view"
                >
                  <LayoutGrid size={16} strokeWidth={2} />
                </button>
                <button
                  type="button"
                  className={view === "list" ? "lead-exchange__view-btn--active" : ""}
                  onClick={() => changeView("list")}
                  aria-label="List view"
                  aria-pressed={view === "list"}
                  title="List view"
                >
                  <List size={16} strokeWidth={2} />
                </button>
              </div>
                </div>
              </div>
            </div>
          </div>

          {showPathEmpty ? (
            <PathEmptyState
              label={scenarioFilter || (pathFilter === "unhappy" ? "Unhappy" : "Happy")}
              onClear={clearPathFilters}
            />
          ) : view === "list" ? (
            <Table
              columns={columns}
              rows={pageRows}
              loading={loading}
              emptyMessage="No leads match your search"
              onRowClick={(row) => openDetail(row)}
            />
          ) : (
            <div className="lead-exchange__grid">
              {loading ? (
                Array.from({ length: pageSize }).map((_, i) => <LeadCardSkeleton key={i} />)
              ) : pageRows.length === 0 ? (
                <div className="lead-exchange__grid-loading">No leads match your search</div>
              ) : (
                pageRows.map((row) => {
                  const removed = row.sync_status === "Removed";
                  const classification = classifyLeadWithDuplicate(row, leads);
                  const isDuplicate = classification.isDuplicate && !removed;
                  // Removed leads are soft-deleted upstream; labelling them
                  // with an integration path would imply live activity.
                  const pathLabel = removed ? "" : classification.label;
                  const tone = removed
                    ? "neutral"
                    : isDuplicate
                      ? "success"
                      : STATUS_TONES[row.lead_status] || "neutral";
                  const isNew = row.lead_status === "Not Contacted" && !removed;
                  const lastActivityLabel = cellText(row.last_status_update || row.assigned_date);
                  const dealerTitle = [row.dealer_name, row.dealer_code].filter(Boolean).join(" · ");
                  const statusColor = removed
                    ? STATUS_BANNER_REMOVED_COLOR
                    : STATUS_BANNER_COLORS[row.lead_status] || STATUS_BANNER_DEFAULT_COLOR;

                  return (
                    <div
                      key={row.ROWID || row.dealer_code + row.customer_name}
                      className={`lead-card lead-card--tone-${tone} ${removed ? "lead-card--removed" : ""} ${
                        isDuplicate ? "lead-card--duplicate" : ""
                      }`}
                      style={{ borderBottomColor: statusColor }}
                      onClick={() => openDetail(row)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          openDetail(row);
                        }
                      }}
                    >
                      {/* ---- Status banner: full-width, centered, colored per status — replaces the badge that used to sit in the header ---- */}
                      {/* Color is passed as a CSS custom property, not backgroundColor —
                          the banner's own box stays transparent; ::before (in CSS) is
                          what's actually colored, since an inline `style` prop can't
                          reach a pseudo-element directly. */}
                      <div className="lead-card__status-banner" style={{ "--lead-status-color": statusColor }}>
                        {removed ? "Removed" : row.lead_status || "—"}
                      </div>

                      <CarFront className="lead-card__watermark lead-card__watermark--front" aria-hidden="true" />
                      <Car className="lead-card__watermark lead-card__watermark--side" aria-hidden="true" />

                      {/* ---- Identity: who this lead is, at a glance ---- */}
                      <div className="lead-card__header">
                        <span className="lead-card__avatar" aria-hidden="true">
                          {initialsFor(row.customer_name)}
                        </span>
                        <div className="lead-card__heading">
                          <h3 className="lead-card__name" title={row.customer_name || "Unnamed lead"}>
                            {row.customer_name || "Unnamed lead"}
                          </h3>
                          <div className="lead-card__subline">
                            {row.ROWID && <span>#{row.ROWID}</span>}
                            {row.ROWID && <span aria-hidden="true">·</span>}
                            <span>{lastActivityLabel}</span>
                          </div>
                        </div>
                      </div>

                      {/* ---- Chips: origin + integration path, scannable at a glance ---- */}
                      <div className="lead-card__chips">
                        {isNew && <span className="lead-card__chip lead-card__chip--new">New</span>}
                        {isDuplicate && (
                          <PathBadge name="Happy 3" title="Duplicate lead linked">
                            Duplicate · Happy 3
                          </PathBadge>
                        )}
                        {!isDuplicate && pathLabel && (
                          <PathBadge name={pathLabel} title={`Integration path: ${pathLabel}`} />
                        )}
                        {row.lead_source && (
                          <span className="lead-card__chip lead-card__chip--source">
                            <Megaphone size={11} strokeWidth={2.5} />
                            {row.lead_source}
                          </span>
                        )}
                      </div>

                      {/* ---- Customer info ---- */}
                      <div className="lead-card__section">
                        <span className="lead-card__section-label">Customer</span>
                        <div className="lead-card__row">
                          <Phone size={14} className="lead-card__row-icon" />
                          {row.mobile_number ? (
                            <>
                              <a
                                href={`tel:${row.mobile_number}`}
                                className="lead-card__row-value lead-card__row-value--link"
                                title={row.mobile_number}
                                onClick={(e) => e.stopPropagation()}
                              >
                                {row.mobile_number}
                              </a>
                              {mobileWarning(row.mobile_number)}
                            </>
                          ) : (
                            <span className="lead-card__row-value lead-card__row-value--muted">
                              No mobile on file
                            </span>
                          )}
                        </div>
                        <div className="lead-card__row">
                          <Mail size={14} className="lead-card__row-icon" />
                          {row.email_address ? (
                            <a
                              href={`mailto:${row.email_address}`}
                              className="lead-card__row-value lead-card__row-value--link"
                              title={row.email_address}
                              onClick={(e) => e.stopPropagation()}
                            >
                              {row.email_address}
                            </a>
                          ) : (
                            <span className="lead-card__row-value lead-card__row-value--muted">
                              No email on file
                            </span>
                          )}
                        </div>
                      </div>

                      {/* ---- Vehicle + dealer info ---- */}
                      <div className="lead-card__section">
                        <span className="lead-card__section-label">Vehicle &amp; Dealer</span>
                        <div className="lead-card__row">
                          <Car size={14} className="lead-card__row-icon" />
                          <span className="lead-card__row-value" title={row.vehicle_model || ""}>
                            {cellText(row.vehicle_model)}
                          </span>
                        </div>
                        <div className="lead-card__row">
                          <Store size={14} className="lead-card__row-icon" />
                          <span className="lead-card__row-value" title={dealerTitle}>
                            {row.dealer_name || "Unassigned"}
                            {row.dealer_code && (
                              <span className="lead-card__row-value-secondary"> · {row.dealer_code}</span>
                            )}
                          </span>
                        </div>
                      </div>

                      {/* ---- Footer: when + the explicit click target ---- */}
                      <div className="lead-card__footer">
                        {/* The whole card opens the details; the dealer's CRM is shown there. */}
                        <span className="lead-card__footer-note">
                          <Calendar size={13} />
                          {row.assigned_date ? `Since ${row.assigned_date}` : "—"}
                        </span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}

          <Pagination
            page={currentPage + 1}
            pageCount={pageCount}
            total={total}
            noun="lead"
            onPageChange={(p) => setPageIndex(p - 1)}
            pageSize={pageSize}
            pageSizeOptions={view === "grid" ? CARD_PAGE_SIZE_OPTIONS : PAGE_SIZE_OPTIONS}
            onPageSizeChange={handlePageSizeChange}
          />

          <OutOfOrderEventsPanel />
        </div>
      )}
    </div>
  );
}

// Unhappy 7 — out-of-order dealer events. A dealer update that arrives
// before its MG enquiry is linked has no MG lead, so it can never be a card
// in the lead list above. This panel surfaces those dealer records; the
// full list now opens in OutOfOrderEventsOffcanvas rather than an inline
// table, so this section stays a compact summary + entry point. It is
// self-contained: it neither reads nor changes the lead list's state, and
// opening/closing its offcanvas is a separate local boolean that never
// touches search/filter/pagination/detail-view state either.
const OUT_OF_ORDER_REFRESH_MS = 120000;

function OutOfOrderEventsPanel() {
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [offcanvasOpen, setOffcanvasOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const requestRef = useRef(null);
  const mountedRef = useRef(false);

  if (!requestRef.current) {
    // Manual refresh and the poll share one request, including slow responses.
    requestRef.current = createSingleFlight(async () => {
      try {
        const result = await adminDashboardService.listOutOfOrderEvents();
        if (!mountedRef.current) return;
        setEvents(result);
        setError(null);
      } catch (err) {
        if (mountedRef.current) setError(err?.response?.data?.error || "Couldn't load dealer events.");
      } finally {
        if (mountedRef.current) setLoading(false);
      }
    });
  }
  const load = requestRef.current;

  // Manual refresh: immediate fetch with visible feedback
  // (spinner + disabled) so the click doesn't look like a no-op when the
  // data hasn't changed.
  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    await load();
    if (mountedRef.current) setRefreshing(false);
  };

  useEffect(() => {
    mountedRef.current = true;
    // Secondary panel: let the leads table request go first on page open.
    const stop = startVisiblePolling(load, OUT_OF_ORDER_REFRESH_MS, document, { initialDelayMs: 1200 });
    return () => {
      mountedRef.current = false;
      stop();
    };
  }, [load]);

  if (loading) return null;
  if (!error && events.length === 0) return null;

  const heldCount = events.filter((e) => e.state === "HELD").length;

  return (
    <section className="ooo-panel" aria-labelledby="ooo-panel-title">
      <div className="ooo-panel__header">
        <div>
          <div className="ooo-panel__title-row">
            <h3 id="ooo-panel-title" className="ooo-panel__title">
              Dealer updates awaiting an MG enquiry
            </h3>
            <PathBadge name="Unhappy 7" />
          </div>
          <p className="ooo-panel__subtitle">
            Out-of-order events: the dealer CRM sent an update for a record with no linked MG
            enquiry. It is held — never applied to the wrong enquiry — and released once the
            enquiry exists, or expired with an alert after the retention period.
          </p>
        </div>
        <button
          type="button"
          className={`ooo-panel__refresh${refreshing ? " ooo-panel__refresh--spinning" : ""}`}
          onClick={handleRefresh}
          disabled={refreshing}
          aria-label="Refresh dealer events"
        >
          <RefreshCw size={14} strokeWidth={2} />
          {refreshing ? "Refreshing…" : "Refresh"}
        </button>
      </div>

      {error && <Alert variant="error">{error}</Alert>}

      {events.length > 0 && (
        <div className="ooo-panel__cta">
          <div className="ooo-panel__cta-text">
            <span className="ooo-panel__summary">{heldCount} held · {events.length} total</span>
            <p>Full event details — dealer, status, timestamps and hold reason — are one click away.</p>
          </div>
          <button
            type="button"
            className="ooo-panel__view-btn"
            onClick={() => setOffcanvasOpen(true)}
          >
            <Eye size={14} />
            View Out-of-Order Events
          </button>
        </div>
      )}

      <OutOfOrderEventsOffcanvas
        open={offcanvasOpen}
        onClose={() => setOffcanvasOpen(false)}
        events={events}
        heldCount={heldCount}
      />
    </section>
  );
}
