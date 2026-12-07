import { useEffect, useMemo, useState } from "react";
import {
  RefreshCw,
  CheckCircle2,
  User,
  Calendar,
  Clock,
  Hash,
  Zap,
} from "lucide-react";
import { adminDashboardService } from "../../../services/api/adminDashboardService";
import { syncDealersService, syncLeadsService } from "../../../services/api/syncService";
import useUrlSearch from "../../../hooks/useUrlSearch";
import { useAlerts } from "../../../ui/Alerts/Alerts";
import { useAuth } from "../../../contexts/AuthContext";
import { APP_ROLES } from "../../../constants/auth.constants";
import {
  SCENARIO_LIST,
  SYNC_TYPE_LABELS,
} from "./constants";
import {
  parseErrorEntries,
  resolveRowScenarios,
} from "./scenarios";
import {
  buildSyncLogColumns,
} from "./syncLogColumns";

/**
 * useSyncLogs
 * -----------------------------------------------------------------------
 * State and behaviour for the Sync Logs page: loads the runs, runs a
 * dealer / lead sync, filters and pages the table, and derives what the
 * detail panel shows for the selected run. The page only renders.
 */
export function useSyncLogs() {
  const { showAlert } = useAlerts();
  const { user } = useAuth();
  const isViewUser = user?.appRole === APP_ROLES.VIEW_USER;
  const viewOnlyTitle = isViewUser ? "View-only access" : undefined;

  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);

  const [search, setSearch] = useState("");
  useUrlSearch(setSearch); // ?search= from the navbar search
  const [typeFilter, setTypeFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [triggeredByFilter, setTriggeredByFilter] = useState("");
  const [pathFilter, setPathFilter] = useState("all");
  const [scenarioFilter, setScenarioFilter] = useState("");
  const [pageIndex, setPageIndex] = useState(0);
  const [pageSize, setPageSize] = useState(10);

  const [syncingDealers, setSyncingDealers] = useState(false);
  const [syncingLeads, setSyncingLeads] = useState(false);

  const [selectedLog, setSelectedLog] = useState(null);
  const [activeTab, setActiveTab] = useState("overview");

  const loadLogs = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const result = await adminDashboardService.syncLogs();
      setLogs(result);
    } catch (err) {
      const message = err?.response?.data?.error || "Couldn't load sync logs. Try again.";
      setLoadError(message);
      showAlert("error", message, { title: "Load failed" });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadLogs();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!selectedLog) return undefined;
    setActiveTab("overview");
    const handleKeyDown = (event) => {
      if (event.key === "Escape") setSelectedLog(null);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [selectedLog]);

  const handleSyncDealers = async () => {
    setSyncingDealers(true);
    try {
      const result = await syncDealersService();
      const removedNote = result.recordsRemoved ? `, ${result.recordsRemoved} removed` : "";
      showAlert(
        "success",
        `${result.recordsInserted} new, ${result.recordsUpdated} updated${removedNote}.`,
        { title: "Dealer sync complete" }
      );
      await loadLogs();
    } catch (err) {
      showAlert("error", err?.response?.data?.error || "Dealer sync failed. Try again.", {
        title: "Dealer sync failed",
      });
    } finally {
      setSyncingDealers(false);
    }
  };

  const handleSyncLeads = async () => {
    setSyncingLeads(true);
    try {
      const result = await syncLeadsService();
      const removedNote = result.recordsRemoved ? `, ${result.recordsRemoved} removed` : "";
      showAlert(
        "success",
        `${result.recordsInserted} new, ${result.recordsUpdated} updated${removedNote}.`,
        { title: "Lead sync complete" }
      );
      await loadLogs();
    } catch (err) {
      showAlert("error", err?.response?.data?.error || "Lead sync failed. Try again.", {
        title: "Lead sync failed",
      });
    } finally {
      setSyncingLeads(false);
    }
  };

  const handleRetryFromDetail = async () => {
    if (!selectedLog) return;
    const isDealerSync = selectedLog.sync_type === "Dealer_Sync";
    setSelectedLog(null);
    if (isDealerSync) await handleSyncDealers();
    else await handleSyncLeads();
  };

  const statuses = useMemo(
    () => [...new Set(logs.map((l) => l.status).filter(Boolean))].sort(),
    [logs]
  );

  const triggeredByValues = useMemo(
    () => [...new Set(logs.map((l) => l.triggered_by).filter(Boolean))].sort(),
    [logs]
  );

  const statusOptions = useMemo(
    () => [{ value: "", label: "All statuses" }, ...statuses.map((s) => ({ value: s, label: s }))],
    [statuses]
  );

  const triggeredByOptions = useMemo(
    () => [
      { value: "", label: "Anyone" },
      ...triggeredByValues.map((t) => ({ value: t, label: t })),
    ],
    [triggeredByValues]
  );

  const scenarioOptions = useMemo(() => {
    const relevant = SCENARIO_LIST.filter((s) => pathFilter === "all" || s.path === pathFilter);
    return [
      { value: "", label: pathFilter === "all" ? "All scenarios" : `All ${pathFilter} scenarios` },
      ...relevant.map((s) => ({
        value: s.code,
        label: `${s.path === "happy" ? "Happy" : "Unhappy"} ${s.number} — ${s.label}`,
      })),
    ];
  }, [pathFilter]);

  // Inclusive by design: a mixed run genuinely contains both a happy
  // and an unhappy outcome, so it counts — and shows — under both
  // tabs. That's an accurate reflection of the run, not double
  // counting. "Happy" = "this run had at least one happy outcome",
  // "Unhappy" = "this run had at least one unhappy outcome".
  const pathCounts = useMemo(() => {
    const counts = { happy: 0, unhappy: 0 };
    logs.forEach((log) => {
      const scenarios = resolveRowScenarios(log);
      if (scenarios.some((s) => s.info.path === "happy")) counts.happy += 1;
      if (scenarios.some((s) => s.info.path === "unhappy")) counts.unhappy += 1;
    });
    return counts;
  }, [logs]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return logs.filter((log) => {
      const scenarios = resolveRowScenarios(log);
      const matchesType = !typeFilter || log.sync_type === typeFilter;
      const matchesStatus = !statusFilter || log.status === statusFilter;
      const matchesTriggeredBy = !triggeredByFilter || log.triggered_by === triggeredByFilter;
      const matchesPath = pathFilter === "all" || scenarios.some((s) => s.info.path === pathFilter);
      const matchesScenario = !scenarioFilter || scenarios.some((s) => s.code === scenarioFilter);
      const matchesSearch =
        !term ||
        [log.sync_type, log.sync_trigger, log.triggered_by, log.status]
          .filter(Boolean)
          .some((field) => field.toLowerCase().includes(term));
      return (
        matchesType &&
        matchesStatus &&
        matchesTriggeredBy &&
        matchesPath &&
        matchesScenario &&
        matchesSearch
      );
    });
  }, [logs, search, typeFilter, statusFilter, triggeredByFilter, pathFilter, scenarioFilter]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(pageIndex, pageCount - 1);
  const pageRows = filtered.slice(currentPage * pageSize, currentPage * pageSize + pageSize);

  const resetPage = () => setPageIndex(0);

  const handleSearchChange = (value) => {
    setSearch(value);
    resetPage();
  };

  const handleTypeChange = (value) => {
    setTypeFilter(value);
    resetPage();
  };

  const handleStatusChange = (value) => {
    setStatusFilter(value);
    resetPage();
  };

  const handleTriggeredByChange = (value) => {
    setTriggeredByFilter(value);
    resetPage();
  };

  const handlePathFilterChange = (value) => {
    setPathFilter(value);
    setScenarioFilter("");
    resetPage();
  };

  const handleScenarioFilterChange = (value) => {
    setScenarioFilter(value);
    resetPage();
  };

  const handlePageSizeChange = (value) => {
    setPageSize(Number(value));
    resetPage();
  };

  const hasActiveFilters =
    Boolean(search) ||
    Boolean(typeFilter) ||
    Boolean(statusFilter) ||
    Boolean(triggeredByFilter) ||
    pathFilter !== "all" ||
    Boolean(scenarioFilter);

  const clearFilters = () => {
    setSearch("");
    setTypeFilter("");
    setStatusFilter("");
    setTriggeredByFilter("");
    setPathFilter("all");
    setScenarioFilter("");
    resetPage();
  };

  const columns = buildSyncLogColumns(pathFilter);

  const anySyncing = syncingDealers || syncingLeads;

  const selectedScenarios = useMemo(
    () => (selectedLog ? resolveRowScenarios(selectedLog) : []),
    [selectedLog]
  );
  const selectedErrorEntries = useMemo(
    () => (selectedLog ? parseErrorEntries(selectedLog) : []),
    [selectedLog]
  );
  const hasUnhappy = selectedScenarios.some((s) => s.info.path === "unhappy");
  const hasHappy = selectedScenarios.some((s) => s.info.path === "happy");
  const isMixedOutcome = hasUnhappy && hasHappy;

  const syncInfoFields = selectedLog
    ? [
        { icon: User, label: "Creator ID", value: selectedLog.CREATORID },
        { icon: Zap, label: "Sync Type", value: SYNC_TYPE_LABELS[selectedLog.sync_type] || selectedLog.sync_type },
        { icon: RefreshCw, label: "Sync Trigger", value: selectedLog.sync_trigger },
        { icon: CheckCircle2, label: "Status", value: selectedLog.status, badge: true },
      ].filter((f) => f.value !== undefined && f.value !== null && f.value !== "")
    : [];

  const timeFields = selectedLog
    ? [
        { icon: Calendar, label: "Start Time", value: selectedLog.start_time },
        { icon: Calendar, label: "End Time", value: selectedLog.end_time },
        { icon: Clock, label: "Modified Time", value: selectedLog.MODIFIEDTIME },
        { icon: Clock, label: "Created Time", value: selectedLog.CREATEDTIME },
        { icon: Hash, label: "ROWID", value: selectedLog.ROWID },
      ].filter((f) => f.value !== undefined && f.value !== null && f.value !== "")
    : [];

  const footnote = selectedLog
    ? `This sync was triggered ${
        selectedLog.sync_trigger === "Webhook"
          ? "automatically via webhook"
          : `via ${selectedLog.sync_trigger || "an unspecified trigger"}`
      }${selectedLog.triggered_by ? ` from ${selectedLog.triggered_by}` : ""}.`
    : "";

  return {
    activeTab,
    anySyncing,
    clearFilters,
    columns,
    currentPage,
    filtered,
    footnote,
    handlePageSizeChange,
    handlePathFilterChange,
    handleRetryFromDetail,
    handleScenarioFilterChange,
    handleSearchChange,
    handleStatusChange,
    handleSyncDealers,
    handleSyncLeads,
    handleTriggeredByChange,
    handleTypeChange,
    hasActiveFilters,
    hasUnhappy,
    isMixedOutcome,
    isViewUser,
    loadError,
    loading,
    logs,
    pageCount,
    pageRows,
    pageSize,
    pathCounts,
    pathFilter,
    scenarioFilter,
    scenarioOptions,
    search,
    selectedErrorEntries,
    selectedLog,
    selectedScenarios,
    setActiveTab,
    setLoadError,
    setPageIndex,
    setSelectedLog,
    statusFilter,
    statusOptions,
    syncInfoFields,
    syncingDealers,
    syncingLeads,
    timeFields,
    triggeredByFilter,
    triggeredByOptions,
    typeFilter,
    viewOnlyTitle,
  };
}
