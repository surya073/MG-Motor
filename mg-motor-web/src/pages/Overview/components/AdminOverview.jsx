import { useEffect, useMemo, useState } from "react";
import grayMgCarBg from "../../../assets/dashboardimgs/grayMgCarBg.jpg";
import mgCarPng3 from "../../../assets/dashboardimgs/mgcarpng3.png";
import { adminDashboardService } from "../../../services/api/adminDashboardService";
import { ChartSkeleton } from "../../../ui/Skeleton/PageSkeletons";
import Skeleton from "../../../ui/Skeleton/Skeleton";
import { DealerRankList } from "./DealerRankList";
import { DonutChart, DonutLegend } from "./DonutChart";
import { DrawerStat } from "./Drawer";
import { KpiCard } from "./KpiCard";
import { LeadExchangeHealthPanel } from "./LeadExchangeHealthPanel";
import { OverviewHero } from "./OverviewHero";
import { PipelineStageBar } from "./PipelineBars";
import { SYNC_RUN_OPTIONS, SyncTrendChart } from "./SyncTrendChart";
import { EmptyPlaceholder, FadeImage, Icon } from "./overviewUi";

/**
 * AdminOverview.jsx
 * -----------------------------------------------------------------------
 * The Overview dashboard as an admin sees it: KPI cards, sync trend, pipeline,
 * dealer ranking and lead exchange health.
 */

// Backs the admin "Lead status distribution" donut — grouped from the
// ACTUAL current MG Lead_Status picklist values (see backend's
// summarizeLeadsByRealStatus / VERIFIED-CRM-FACTS.md), not the
// New/Contacted/Test Drive/Quotation/Delivered/Lost taxonomy above,
// which Zoho's Lead_Status has never actually returned — this register
// tracks enquiry-handling stage, not a sale/delivery outcome. Order here
// is the legend/donut draw order: active stages first, then the
// negative/terminal outcomes.
const REAL_STATUS_CARDS = [
  { key: "not_contacted", label: "Not Contacted", color: "var(--color-info, #3B82F6)", icon: "spark" },
  { key: "in_progress", label: "In Progress", color: "var(--color-warning, #F59E0B)", icon: "phone" },
  { key: "not_qualified", label: "Not Qualified", color: "var(--color-violet, #7C4DDA)", icon: "doc" },
  { key: "lost", label: "Lost", color: "var(--color-danger, #DC2626)", icon: "x" },
  { key: "junk", label: "Junk / Spam", color: "#B3261E", icon: "alert" },
  { key: "needs_attention", label: "Needs Attention", color: "#B06C00", icon: "bell" },
  { key: "other", label: "Other", color: "var(--color-text-muted, #9CA3AF)", icon: "square" },
];

// Illustrative trend deltas for the admin KPI row until the dashboard
// API returns real period-over-period comparisons (needs a historical
// snapshot table or a date-filtered leads query to compute honestly).
// Swap each entry for adminDashboardService's actual delta once that
// field exists — the shape ({ direction, value }) is what KpiCard
// already expects.
const DUMMY_KPI_DELTAS = {
  dealers: { direction: "up", value: "+6.25%" },
  leads: { direction: "up", value: "+12.5%" },
  pipeline: { direction: "up", value: "+8.3%" },
  conversion: { direction: "up", value: "+1.2%" },
};

function AdminOverview({ data, openDrawer }) {
  const {
    totalDealers,
    totalLeads,
    leadStatusSummary,
    leadStatusBreakdown,
    dealerStatusSummary,
    topDealers,
    recentSyncLogs,
  } = data;

  // Real, current status distribution — see REAL_STATUS_CARDS above and
  // summarizeLeadsByRealStatus on the backend. Zero-value buckets are
  // dropped so the donut/legend only ever shows statuses actually present
  // in the network right now, and totalActiveLeads (which excludes
  // soft-deleted/Removed leads) is what percentages are computed against,
  // so the ring and its legend always reconcile to the same 100%.
  const totalActiveLeads = leadStatusBreakdown?.total ?? totalLeads;
  const segments = REAL_STATUS_CARDS
    .map((c) => ({ ...c, value: leadStatusBreakdown?.[c.key] || 0 }))
    .filter((s) => s.value > 0);

  const activePipeline = (leadStatusSummary.new || 0)
    + (leadStatusSummary.contacted || 0)
    + (leadStatusSummary.test_drive || 0)
    + (leadStatusSummary.quotation || 0);
  const conversionPct = totalLeads > 0
    ? Math.round(((leadStatusSummary.delivered || 0) / totalLeads) * 100)
    : 0;

  // Real values from dealerStatusSummary (adminDashboardService.js →
  // summarizeDealerStatus) — no more * 0.85 estimate.
  const {
    active: activeDealers = 0,
    inactive: inactiveDealers = 0,
    pending: pendingDealers = 0,
  } = dealerStatusSummary || {};

  // Dealer performance comparison reads real topDealers (ranked by lead
  // volume) instead of the old DUMMY_TOP_DEALERS score.
  const dealerComparison = useMemo(
    () => (topDealers || []).map((d) => ({ label: d.name?.replace("MG ", "") || d.dealer_code, value: d.total_leads })),
    [topDealers]
  );

  // Dedicated deeper sync-log fetch for the trend chart — decoupled
  // from the 5-row recentSyncLogs used by the activity table, so the
  // chart has enough real points to draw a meaningful curve.
  const [trendLogs, setTrendLogs] = useState(recentSyncLogs);
  const [trendLoading, setTrendLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    adminDashboardService.syncLogs({ limit: Math.max(...SYNC_RUN_OPTIONS) })
      .then((logs) => { if (!cancelled) setTrendLogs(logs); })
      .catch(() => { /* falls back to the 5-row summary already in state */ })
      .finally(() => { if (!cancelled) setTrendLoading(false); });
    return () => { cancelled = true; };
  }, []);

  const recentlySyncedDealers = useMemo(
    () => recentSyncLogs.filter((l) => l.sync_type?.toLowerCase().includes("dealer")).slice(0, 5),
    [recentSyncLogs]
  );

  function openDealerDetail(dealer) {
    openDrawer(dealer.name, `${dealer.region} · ${dealer.conversion_rate}% conversion`, (
      <>
        <div className="drawer-stats">
          <DrawerStat label="Total leads" value={dealer.total_leads} />
          <DrawerStat label="Delivered" value={dealer.delivered} />
          <DrawerStat label="Conversion" value={`${dealer.conversion_rate}%`} />
          <DrawerStat label="Region" value={dealer.region} />
        </div>
      </>
    ));
  }

  function openStatusDetail(segment) {
    openDrawer(segment.label, "Network-wide lead status", (
      <>
        <div className="drawer-stats">
          <DrawerStat label="Count" value={segment.value} />
          <DrawerStat label="Share of total" value={`${totalLeads > 0 ? Math.round((segment.value / totalLeads) * 100) : 0}%`} />
        </div>
      </>
    ));
  }

  return (
    <div className="overview">
      <OverviewHero
        eyebrow="Network overview"
        title="MG Motor"
        titleAccent="Lead Exchange"
        subtitle={`${totalDealers} dealers · ${totalLeads} leads across the network`}
        stats={[
          { icon: "building", value: totalDealers, label: "Dealers", tone: "danger" },
          { icon: "car", value: totalLeads, label: "Total leads", tone: "accent" },
          { icon: "users", value: activeDealers, label: "Active today", tone: "success" },
        ]}
      />

      <div className="overview__kpis">
        <KpiCard
          icon="building"
          label="Total dealers"
          value={totalDealers}
          tone="danger"
          meta={`${activeDealers} active · ${inactiveDealers} inactive${pendingDealers ? ` · ${pendingDealers} pending` : ""}`}
          delta={DUMMY_KPI_DELTAS.dealers}
          onClick={() => openDrawer("Dealer summary", "Network overview", (
            <div className="drawer-stats">
              <DrawerStat label="Total" value={totalDealers} />
              <DrawerStat label="Active" value={activeDealers} />
              <DrawerStat label="Inactive" value={inactiveDealers} />
              <DrawerStat label="Pending" value={pendingDealers} />
            </div>
          ))}
        />
        <KpiCard
          icon="car"
          label="Total leads"
          value={totalLeads}
          tone="info"
          meta="Across all dealers"
          delta={DUMMY_KPI_DELTAS.leads}
          onClick={() => openStatusDetail({ label: "All leads", value: totalLeads })}
        />
        <KpiCard
          icon="trending"
          label="Active pipeline"
          value={activePipeline}
          tone="success"
          meta="Leads in progress"
          delta={DUMMY_KPI_DELTAS.pipeline}
        />
        <KpiCard
          icon="check"
          label="Conversion rate"
          value={conversionPct}
          suffix="%"
          tone="violet"
          meta="From pipeline"
          delta={DUMMY_KPI_DELTAS.conversion}
          accent
        />
      </div>

      {/* NEW — Lead Exchange Health / Middleware Monitoring dashboard.
          Self-contained: owns its own date-range/dealer filters and
          fetches its own data (getLeadExchangeHealth / getIntegrationLogs),
          independent of the dashboardSummary-driven sections below. */}
      <LeadExchangeHealthPanel openDrawer={openDrawer} />

      <div className="panel-card">
        <div className="panel-card__header">
          <div>
            <h3>Lead status distribution</h3>
            <p className="panel-card__subtitle">Network-wide, current status of every active lead</p>
          </div>
          <span className="panel-card__meta">{totalActiveLeads.toLocaleString()} active leads</span>
        </div>
        {segments.length === 0 ? (
          <EmptyPlaceholder icon="car" title="No active leads yet" hint="Status distribution will appear once leads enter the network." />
        ) : (
          <div className="overview__donut-row">
            <DonutChart segments={segments} />
            <DonutLegend segments={segments} total={totalActiveLeads} onSelect={openStatusDetail} />
          </div>
        )}
      </div>

      <div className="panel-card">
        {trendLoading ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 16, minHeight: 280 }} aria-busy="true">
            <Skeleton width="30%" height={16} />
            <ChartSkeleton />
          </div>
        ) : (
          <SyncTrendChart logs={trendLogs} />
        )}
      </div>

      <div className="overview__mid">
        <div className="panel-card panel-card--art">
          <FadeImage src={mgCarPng3} alt="" className="panel-card__watermark-img" />
          <div className="panel-card__header">
            <h3>Dealer performance comparison</h3>
            <span className="panel-card__meta">By lead volume</span>
          </div>
          {dealerComparison.length === 0 ? (
            <EmptyPlaceholder icon="trophy" title="No dealers with leads yet" hint="Dealers will be ranked here once they receive leads." />
          ) : (
            <DealerRankList dealers={dealerComparison} />
          )}
        </div>

        <div className="panel-card panel-card--art">
          <FadeImage src={grayMgCarBg} alt="" className="panel-card__watermark-img panel-card__watermark-img--bg" />
          <div className="panel-card__header">
            <h3>Pipeline progress</h3>
            <span className="panel-card__meta">Share of active leads</span>
          </div>
          <PipelineStageBar segments={segments} total={totalActiveLeads} />
        </div>
      </div>

      <div className="overview__mid">
        <div className="panel-card">
          <div className="panel-card__header">
            <h3>Top performing dealers</h3>
            <span className="panel-card__meta">By lead volume</span>
          </div>
          {(topDealers || []).length === 0 ? (
            <EmptyPlaceholder icon="building" title="No dealers with leads yet" hint="Top performers by lead volume will be listed here." />
          ) : (
            <ul className="dealer-list">
              {topDealers.map((d) => (
                <li key={d.dealer_code} className="dealer-list__item" onClick={() => openDealerDetail(d)}>
                  <span className="dealer-list__avatar">{d.name?.split(" ")[1]?.[0] || d.name?.[0] || "?"}</span>
                  <div className="dealer-list__info">
                    <span className="dealer-list__name">{d.name}</span>
                    <span className="dealer-list__region">{d.region}</span>
                  </div>
                  <span className="dealer-list__score">{d.total_leads} leads</span>
                  <Icon name="chevron" size={14} className="dealer-list__chevron" />
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="panel-card">
          <div className="panel-card__header">
            <h3>Recently synced dealers</h3>
            <span className="panel-card__meta">Latest dealer sync runs</span>
          </div>
          {recentlySyncedDealers.length === 0 ? (
            <EmptyPlaceholder icon="refresh" title="No dealer sync runs yet" hint="Recent dealer syncs and their status will appear here." />
          ) : (
            <ul className="dealer-list">
              {recentlySyncedDealers.map((log) => (
                <li key={log.ROWID} className="dealer-list__item dealer-list__item--static">
                  <span className="dealer-list__avatar"><Icon name="refresh" size={14} /></span>
                  <div className="dealer-list__info">
                    <span className="dealer-list__name">{log.sync_trigger}</span>
                    <span className="dealer-list__region mono">{log.start_time}</span>
                  </div>
                  <span
                    className={`status-pill status-pill--${
                      log.status === "Success" ? "success" : log.status === "Partial" ? "pending" : "danger"
                    }`}
                  >
                    {log.status}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <div className="panel-card overview__table">
        <div className="panel-card__header">
          <h3>Recent sync activity</h3>
          <span className="panel-card__meta">Latest {recentSyncLogs.length} runs</span>
        </div>
        {recentSyncLogs.length === 0 ? (
          <EmptyPlaceholder compact icon="clock" title="No sync activity yet" hint="Sync runs will be listed here as they happen." />
        ) : (
        <table>
          <thead>
            <tr>
              <th>Type</th>
              <th>Trigger</th>
              <th>Fetched</th>
              <th>Inserted</th>
              <th>Updated</th>
              <th>Failed</th>
              <th>Status</th>
              <th>Started</th>
            </tr>
          </thead>
          <tbody>
            {recentSyncLogs.map((log) => (
              <tr
                key={log.ROWID}
                className="overview__table-row"
                onClick={() => openDrawer("Sync run", log.start_time, (
                  <>
                    <div className="drawer-stats">
                      <DrawerStat label="Fetched" value={log.total_records_fetched} />
                      <DrawerStat label="Inserted" value={log.records_inserted} />
                      <DrawerStat label="Updated" value={log.records_updated} />
                      <DrawerStat label="Failed" value={log.records_failed} />
                    </div>
                    <p className="drawer-note">Type: {log.sync_type} · Trigger: {log.sync_trigger} · Status: {log.status}</p>
                  </>
                ))}
              >
                <td>{log.sync_type}</td>
                <td>{log.sync_trigger}</td>
                <td>{log.total_records_fetched}</td>
                <td>{log.records_inserted}</td>
                <td>{log.records_updated}</td>
                <td className={Number(log.records_failed) > 0 ? "text-danger" : undefined}>
                  {log.records_failed}
                </td>
                <td>
                  <span
                    className={`status-pill status-pill--${
                      log.status === "Success" ? "success" : log.status === "Partial" ? "pending" : "danger"
                    }`}
                  >
                    {log.status}
                  </span>
                </td>
                <td className="mono">{log.start_time}</td>
              </tr>
            ))}
          </tbody>
        </table>
        )}
      </div>
    </div>
  );
}

export {
  REAL_STATUS_CARDS,
  DUMMY_KPI_DELTAS,
  AdminOverview,
};
