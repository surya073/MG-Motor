import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ROUTES } from "../../../constants/routes.constants";
import { adminDashboardService } from "../../../services/api/adminDashboardService";
import { useAlerts } from "../../../ui/Alerts/Alerts";
import { KpiRowSkeleton, PanelSkeleton } from "../../../ui/Skeleton/PageSkeletons";
import OutOfOrderEventsOffcanvas from "../../LeadExchange/components/OutOfOrderEventsOffcanvas";
import { SCENARIO_META } from "../scenarioMeta";
import { DateRangeFilterBar, computePresetRange } from "./DateRangeFilterBar";
import { DrawerStat } from "./Drawer";
import { KpiCard } from "./KpiCard";
import MonitoringCard, { bucketByDay, healthTone } from "./MonitoringCard";
import ProcessPathCard from "./ProcessPathCard";
import ProgressRing from "./ProgressRing";
import { EmptyPlaceholder, Icon } from "./overviewUi";

/**
 * LeadExchangeHealthPanel.jsx
 * -----------------------------------------------------------------------
 * Lead exchange health panel: scenario counts (Happy / Unhappy) per dealer
 * for a date range, with drill-down into the side drawer.
 */

/**
 * LeadExchangeHealthPanel — owns the date-range/dealer filter state,
 * fetches getLeadExchangeHealth() once per "Apply", and renders the
 * health summary cards, Happy/Unhappy Path cards, a "View Integration"
 * entry point into the dedicated Integrations page (IntegrationsPage.jsx
 * owns the full error report + its own filters now), and the Dealer
 * Health / SLA / Duplicate Leads monitoring cards.
 */
function LeadExchangeHealthPanel({ openDrawer }) {
  const navigate = useNavigate();
  const { warning } = useAlerts();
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

  const [health, setHealth] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Unhappy 7 (out-of-order dealer events) opens its own side panel instead
  // of the lead list — those events have no MG lead to show there.
  const [oooOpen, setOooOpen] = useState(false);
  const [oooEvents, setOooEvents] = useState([]);

  // Dealer list for the filter dropdown — fetched once, reused by both
  // the filter bar and the Error Report's own dealer filter, so it is
  // never re-fetched on every filter change.
  useEffect(() => {
    adminDashboardService.listDealers().then(setDealers).catch(() => {
      setDealers([]);
      warning("The dealer filter list could not be loaded, so only All Dealers is available.", {
        title: "Dealers unavailable",
      });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    adminDashboardService.getLeadExchangeHealth(appliedFilters)
      .then((result) => { if (!cancelled) setHealth(result); })
      .catch((err) => { if (!cancelled) setError(err?.response?.data?.error || "Couldn't load Lead Exchange health."); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [appliedFilters]);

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

  // Clicking a path card jumps straight to the Lead Exchange page (Unhappy 7
  // is the exception — it opens the Out-of-Order Events side panel here),
  // pre-filtered to that exact scenario (e.g. "Unhappy 3") via a query
  // param LeadExchangePage.jsx reads on mount — this is the actual list
  // of leads on that path, not just a summary drawer.
  function openPathDetails(scenario) {
    if (scenario.name === "Unhappy 7") {
      setOooOpen(true);
      adminDashboardService
        .listOutOfOrderEvents()
        .then((events) => setOooEvents(events || []))
        .catch(() => setOooEvents([]));
      return;
    }
    navigate(`${ROUTES.LEAD_EXCHANGE}?scenario=${encodeURIComponent(scenario.name)}`);
  }

  // Real derived values feeding the three monitoring cards below — every
  // input here (activeInRange/total, breachPercent, duplicates.total,
  // leadStatusSummary.total) already exists on `health`; only the %
  // and the day-bucketed trend are computed, never invented. Thresholds
  // passed to healthTone are a presentation choice (which % counts as
  // healthy/warning/critical for this metric), not new data.
  const dealerActivePercent = health?.dealerHealth?.total > 0
    ? Math.round((health.dealerHealth.activeInRange / health.dealerHealth.total) * 100)
    : 0;
  const dealerHealthCardTone = healthTone(dealerActivePercent, { goodThreshold: 80, warnThreshold: 50, higherIsBetter: true });
  // No dated per-dealer event list exists for Dealer Health (unlike SLA
  // breaches / duplicates below), so its "wave" reflects the real
  // Active/No Sync/Errors composition rather than a trend over time.
  const dealerCompositionPoints = health?.dealerHealth?.total > 0
    ? [
        { label: "Active", value: health.dealerHealth.activeInRange },
        { label: "No Sync", value: health.dealerHealth.noSuccessfulSyncInRange },
        { label: "Errors", value: health.dealerHealth.withErrorsInRange },
      ]
    : [];

  const slaCardTone = healthTone(health?.sla?.breachPercent, { goodThreshold: 10, warnThreshold: 30, higherIsBetter: false });
  const slaTrendPoints = bucketByDay(health?.sla?.recentBreaches);

  const duplicatePercent = health?.leadStatusSummary?.total > 0
    ? Math.round((health.duplicates.total / health.leadStatusSummary.total) * 100)
    : 0;
  const duplicateCardTone = healthTone(duplicatePercent, { goodThreshold: 5, warnThreshold: 15, higherIsBetter: false });
  const duplicateTrendPoints = bucketByDay(health?.duplicates?.recent);

  return (
    <div className="health-panel">
      <div className="panel-card health-panel__filters">
        <div className="panel-card__header">
          <h3>Lead Exchange Overview</h3>
          <span className="panel-card__meta">
            {appliedFilters.fromDate} → {appliedFilters.toDate}
            {appliedFilters.dealerCode ? ` · ${appliedFilters.dealerCode}` : ""}
            {health?.truncated && (
              <span
                className="health-panel__partial"
                title="This range has more integration events than a single fetch covers, so the counts below are partial. Narrow the date range for a complete count."
              >
                Partial data
              </span>
            )}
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

      {loading ? (
        <>
          <KpiRowSkeleton count={8} />
          <PanelSkeleton variant="lines" rows={4} minHeight={200} />
        </>
      ) : error ? (
        <div className="panel-card">
          <EmptyPlaceholder icon="alert" title="Couldn't load Lead Exchange health" hint={error} />
          <div style={{ display: "flex", justifyContent: "center", marginTop: 12 }}>
            <button type="button" className="health-filterbar__apply" onClick={handleApply}>
              Retry
            </button>
          </div>
        </div>
      ) : !health ? (
        <div className="panel-card">
          <EmptyPlaceholder icon="trending" title="No health data yet" hint="Apply a date range to load Lead Exchange health." />
        </div>
      ) : (
        <>
          <div className="overview__kpis">
            <KpiCard icon="car" label="Total Leads" value={health.leadStatusSummary.total} tone="info" meta="In selected range" />
            <KpiCard icon="check" label="Successful" value={health.exchangeHealth.successfulExchanges} tone="success" />
            <KpiCard icon="x" label="Failed" value={health.exchangeHealth.failedExchanges} tone="danger" />
            <KpiCard icon="trending" label="Success Rate" value={health.exchangeHealth.successRate} suffix="%" tone="violet" />
            <KpiCard
              icon="alert"
              label="SLA Breaches"
              value={health.sla.breached}
              tone="danger"
              meta={`${health.sla.breachPercent}% of ${health.sla.monitored} monitored`}
            />
            <KpiCard
              icon="refresh"
              label="Duplicate Leads"
              value={health.duplicates.total}
              tone="warning"
              meta={`${health.duplicates.dealersAffected} dealer(s) affected`}
            />
            <KpiCard
              icon="building"
              label="Inactive Dealers"
              value={health.dealerHealth.noSuccessfulSyncInRange}
              tone="danger"
              meta={`of ${health.dealerHealth.total} dealers`}
            />
            <KpiCard icon="check" label="Active Dealers" value={health.dealerHealth.activeInRange} tone="success" />
          </div>

          {/* Exchange health hero — same exchangeHealth numbers as the KPI
              row above, just given a ring so "success rate" reads at a
              glance instead of as one more flat statistic tile. */}
          <button
            type="button"
            className="panel-card exchange-health-hero"
            onClick={() => openDrawer(
              "Lead Exchange Health",
              `${appliedFilters.fromDate} → ${appliedFilters.toDate}${appliedFilters.dealerCode ? ` · ${appliedFilters.dealerCode}` : ""}`,
              (
                <div className="drawer-stats">
                  <DrawerStat label="Total events" value={health.exchangeHealth.totalEvents} />
                  <DrawerStat label="Successful" value={health.exchangeHealth.successfulExchanges} />
                  <DrawerStat label="Failed" value={health.exchangeHealth.failedExchanges} />
                  <DrawerStat label="Success rate" value={`${health.exchangeHealth.successRate}%`} />
                </div>
              )
            )}
          >
            <div className="exchange-health-hero__rings">
              <div className="exchange-health-hero__ring-block">
                <ProgressRing
                  percent={health.exchangeHealth.successRate}
                  tone="success"
                  centerValue={`${health.exchangeHealth.successRate}%`}
                  centerLabel="Success"
                />
                <span className="exchange-health-hero__ring-caption">Exchange success rate</span>
              </div>
            </div>
            <div className="exchange-health-hero__metrics">
              <div className="exchange-health-hero__metric">
                <span className="exchange-health-hero__metric-value">{health.exchangeHealth.totalEvents.toLocaleString()}</span>
                <span className="exchange-health-hero__metric-label">Total events</span>
              </div>
              <div className="exchange-health-hero__metric">
                <span className="exchange-health-hero__metric-value">{health.exchangeHealth.successfulExchanges.toLocaleString()}</span>
                <span className="exchange-health-hero__metric-label">Successful</span>
              </div>
              <div className="exchange-health-hero__metric">
                <span className="exchange-health-hero__metric-value">{health.exchangeHealth.failedExchanges.toLocaleString()}</span>
                <span className="exchange-health-hero__metric-label">Failed</span>
              </div>
            </div>
          </button>

          <div className="panel-card">
            <div className="panel-card__header">
              <h3>Happy Paths</h3>
              <span className="panel-card__meta">{health.exchangeHealth.successfulExchanges.toLocaleString()} successful exchanges</span>
            </div>
            {health.happyPaths.length === 0 ? (
              <EmptyPlaceholder
                compact
                icon="check"
                title="No successful integration flows"
                hint="Try widening the date range or selecting a different dealer."
              />
            ) : (
              <div className="process-path-card-grid">
                {health.happyPaths.map((s) => (
                  <ProcessPathCard
                    key={s.name}
                    scenario={s}
                    meta={SCENARIO_META[s.name]}
                    dealersTotal={health.dealerHealth?.total}
                    shareOfCategory={
                      health.exchangeHealth.successfulExchanges > 0
                        ? (s.count / health.exchangeHealth.successfulExchanges) * 100
                        : null
                    }
                    onOpenDetails={(scenario) => openPathDetails(scenario)}
                  />
                ))}
              </div>
            )}
          </div>

          <div className="panel-card">
            <div className="panel-card__header">
              <h3>Unhappy Paths</h3>
              <span className="panel-card__meta">{health.exchangeHealth.failedExchanges.toLocaleString()} failed exchanges</span>
            </div>
            {health.unhappyPaths.length === 0 ? (
              <EmptyPlaceholder
                compact
                icon="check"
                title="No integration failures"
                hint="Everything in this range exchanged cleanly."
              />
            ) : (
              <div className="process-path-card-grid">
                {health.unhappyPaths.map((s) => (
                  <ProcessPathCard
                    key={s.name}
                    scenario={s}
                    meta={SCENARIO_META[s.name]}
                    dealersTotal={health.dealerHealth?.total}
                    shareOfCategory={
                      health.exchangeHealth.failedExchanges > 0
                        ? (s.count / health.exchangeHealth.failedExchanges) * 100
                        : null
                    }
                    onOpenDetails={(scenario) => openPathDetails(scenario)}
                  />
                ))}
              </div>
            )}
          </div>

          {/* Integration Errors moved to its own page — see IntegrationsPage.jsx.
              Keeps this dashboard a clean summary; the full filterable
              report lives one click away, same data, same endpoint. */}
          <div className="panel-card integration-cta">
            <div className="integration-cta__text">
              <h3>Integration Errors</h3>
              <p>Detailed, filterable dealer integration error report has moved to its own page.</p>
            </div>
            <button
              type="button"
              className="integration-cta__button"
              onClick={() => navigate(ROUTES.INTEGRATIONS)}
            >
              View Integration
            </button>
          </div>

          <div className="monitoring-grid">
            <MonitoringCard
              title="Dealer Health"
              icon={<Icon name="building" size={18} />}
              tone={dealerHealthCardTone}
              kpiValue={`${dealerActivePercent}%`}
              kpiLabel={`Active of ${health.dealerHealth.total} dealers`}
              supporting={`${health.dealerHealth.withErrorsInRange} with errors`}
              trendPoints={dealerCompositionPoints}
              trendCaption="Active · No sync · Errors"
            >
              <p className="drawer-note">{health.dealerHealth.definitionNote}</p>
            </MonitoringCard>

            <MonitoringCard
              title="SLA Monitoring"
              icon={<Icon name="clock" size={18} />}
              tone={slaCardTone}
              kpiValue={`${health.sla.breachPercent}%`}
              kpiLabel={`Breach rate · ${health.sla.monitored} monitored`}
              supporting={
                health.sla.avgBreachMinutes != null
                  ? `${health.sla.breached} breached · avg ${health.sla.avgBreachMinutes} min`
                  : `${health.sla.breached} breached`
              }
              trendPoints={slaTrendPoints}
              trendCaption="Breaches per day"
            >
              {health.sla.recentBreaches.length === 0 ? (
                <EmptyPlaceholder compact icon="clock" title="No SLA breaches" hint="Dealers are responding within the SLA window." />
              ) : (
                <ul className="task-list">
                  {health.sla.recentBreaches.slice(0, 5).map((b, i) => (
                    <li className="task-list__item" key={i}>
                      <span className="task-list__title">{b.dealerCode || "—"} · {b.leadId || "—"}</span>
                      <span className="task-list__time mono">
                        {b.breachDurationMinutes != null ? `${b.breachDurationMinutes} min over` : b.date}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </MonitoringCard>

            <MonitoringCard
              title="Duplicate Leads"
              icon={<Icon name="refresh" size={18} />}
              tone={duplicateCardTone}
              kpiValue={`${duplicatePercent}%`}
              kpiLabel={`Duplicate rate · ${health.leadStatusSummary.total} leads`}
              supporting={`${health.duplicates.total} duplicates · ${health.duplicates.dealersAffected} dealer(s)`}
              trendPoints={duplicateTrendPoints}
              trendCaption="Duplicates per day"
            >
              {health.duplicates.recent.length === 0 ? (
                <EmptyPlaceholder compact icon="refresh" title="No duplicate leads" hint="Duplicate enquiries linked in this range will be listed here." />
              ) : (
                <ul className="task-list">
                  {health.duplicates.recent.slice(0, 5).map((d, i) => (
                    <li className="task-list__item" key={i}>
                      <span className="task-list__title">
                        {d.dealerCode || "—"} · linked {d.linkedLeadId || "—"} → {d.originalLeadId || "—"}
                      </span>
                      <span className="task-list__time mono">
                        {d.gapMinutes != null ? `${d.gapMinutes} min gap` : d.date}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </MonitoringCard>
          </div>
        </>
      )}

      <OutOfOrderEventsOffcanvas
        open={oooOpen}
        onClose={() => setOooOpen(false)}
        events={oooEvents}
        heldCount={oooEvents.filter((e) => e.state === "HELD").length}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Dummy data helpers — STILL DUMMY, clearly isolated so they're      */
/* trivial to swap for real API responses later. Each block below is  */
/* labelled with exactly what backend support it needs.               */
/* ------------------------------------------------------------------ */

export {
  LeadExchangeHealthPanel,
};
