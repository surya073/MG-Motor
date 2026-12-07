import mgCarPng4 from "../../../assets/dashboardimgs/mgcarpng4.png";
import { DonutLegend } from "./DonutChart";
import { ActivityTimeline, DrawerStat } from "./Drawer";
import { KpiCard } from "./KpiCard";
import { OverviewHero } from "./OverviewHero";
import { PipelineFunnelBar } from "./PipelineBars";
import { EmptyPlaceholder, FadeImage, Icon } from "./overviewUi";

/**
 * DealerOverview.jsx
 * -----------------------------------------------------------------------
 * The Overview dashboard as a dealer sees it.
 */

const STATUS_CARDS = [
  { key: "new", label: "New", color: "var(--color-info, #3B82F6)", icon: "spark" },
  { key: "contacted", label: "Contacted", color: "var(--color-accent, #DC2626)", icon: "phone" },
  { key: "test_drive", label: "Test Drive", color: "var(--color-warning, #F59E0B)", icon: "car" },
  { key: "quotation", label: "Quotation", color: "var(--color-violet, #7C4DDA)", icon: "doc" },
  { key: "delivered", label: "Delivered", color: "var(--color-success, #16A34A)", icon: "check" },
  { key: "lost", label: "Lost", color: "var(--color-danger, #DC2626)", icon: "x" },
];

// Dealer-side timeline — needs an updated_at/status-history column on
// leads (or a lead_activity_log table) to become real, same gap noted
// for the admin timeline in adminDashboardService.js.
const DUMMY_TIMELINE_DEALER = [
  { icon: "phone", tone: "accent", title: "Follow-up call logged", meta: "Lead: R. Sharma — Test Drive stage", time: "20 min ago" },
  { icon: "check", tone: "success", title: "Lead closed — delivered", meta: "MG Hector · A. Fernandes", time: "1 hr ago" },
  { icon: "spark", tone: "info", title: "New lead assigned", meta: "MG Astor enquiry", time: "3 hr ago" },
  { icon: "calendar", tone: "warning", title: "Test drive scheduled", meta: "Tomorrow, 11:00 AM", time: "4 hr ago" },
];

// Needs: a tasks/reminders table (dealer-scoped) — nothing like this
// exists in the current schema.
const DUMMY_NOTIFICATIONS = [
  { icon: "bell", title: "3 leads waiting over 48 hrs", tone: "warning" },
  { icon: "check", title: "Monthly target 82% complete", tone: "success" },
  { icon: "refresh", title: "Your data last synced 6 min ago", tone: "info" },
];

const DUMMY_TASKS = [
  { icon: "phone", title: "Call back R. Sharma", time: "Today, 3:00 PM" },
  { icon: "car", title: "Test drive — MG4 Electric", time: "Today, 5:30 PM" },
  { icon: "doc", title: "Send quotation to A. Iyer", time: "Tomorrow, 10:00 AM" },
];

/* ------------------------------------------------------------------ */
/* Dealer view                                                        */
/* ------------------------------------------------------------------ */

function DealerOverview({ summary, openDrawer }) {
  const segments = STATUS_CARDS.map((c) => ({ ...c, value: summary[c.key] || 0 }));
  const conversionPct = summary.total > 0
    ? Math.round(((summary.delivered || 0) / summary.total) * 100)
    : 0;

  function openStatusDetail(segment) {
    openDrawer(segment.label, "Lead status breakdown", (
      <>
        <div className="drawer-stats">
          <DrawerStat label="Count" value={segment.value} />
          <DrawerStat label="Share of total" value={`${summary.total > 0 ? Math.round((segment.value / summary.total) * 100) : 0}%`} />
        </div>
        <p className="drawer-note">
          Detailed record list for this status will appear here once the leads
          endpoint supports server-side status filtering from this panel.
        </p>
      </>
    ));
  }

  return (
    <div className="overview">
      <OverviewHero
        eyebrow="Dealer portal"
        title="Your leads,"
        titleAccent="at a glance"
        subtitle={`${summary.total || 0} leads in your pipeline`}
        stats={[
          { icon: "car", value: summary.total || 0, label: "Total leads", tone: "danger" },
          { icon: "check", value: summary.delivered || 0, label: "Delivered", tone: "accent" },
          { icon: "clock", value: summary.pending || 0, label: "Pending", tone: "success" },
        ]}
      />

      <div className="overview__kpis">
        <KpiCard icon="car" label="Total leads" value={summary.total} tone="accent" accent />
        {STATUS_CARDS.map((c) => (
          <KpiCard
            key={c.key}
            icon={c.icon}
            label={c.label}
            value={summary[c.key] || 0}
            tone={c.key === "lost" ? "danger" : c.key === "delivered" ? "success" : "neutral"}
            onClick={() => openStatusDetail({ ...c, value: summary[c.key] || 0 })}
          />
        ))}
      </div>

      <div className="panel-card panel-card--art">
        <FadeImage src={mgCarPng4} alt="" className="panel-card__watermark-img" />
        <div className="panel-card__header">
          <h3>Your pipeline</h3>
          <span className="panel-card__meta">{conversionPct}% delivered</span>
        </div>
        {!(summary.total > 0) ? (
          <EmptyPlaceholder icon="car" title="No leads in your pipeline yet" hint="New leads assigned to your dealership will appear here." />
        ) : (
          <>
            <PipelineFunnelBar segments={segments} total={summary.total} />
            <DonutLegend segments={segments} total={summary.total} onSelect={openStatusDetail} />
          </>
        )}
      </div>

      <div className="overview__mid">
        <div className="panel-card">
          <div className="panel-card__header">
            <h3>Upcoming tasks</h3>
            <span className="panel-card__meta panel-card__meta--dummy">Sample data</span>
          </div>
          {DUMMY_TASKS.length === 0 && (
            <EmptyPlaceholder compact icon="calendar" title="No upcoming tasks" hint="Callbacks and test drives will be listed here." />
          )}
          <ul className="task-list">
            {DUMMY_TASKS.map((t, i) => (
              <li className="task-list__item" key={i}>
                <span className="task-list__icon"><Icon name={t.icon} size={14} /></span>
                <span className="task-list__title">{t.title}</span>
                <span className="task-list__time mono">{t.time}</span>
              </li>
            ))}
          </ul>
          <div className="panel-card__header panel-card__header--tight">
            <h3>Notifications</h3>
            <span className="panel-card__meta panel-card__meta--dummy">Sample data</span>
          </div>
          {DUMMY_NOTIFICATIONS.length === 0 && (
            <EmptyPlaceholder compact icon="bell" title="You're all caught up" hint="No new notifications." />
          )}
          <ul className="notif-list">
            {DUMMY_NOTIFICATIONS.map((n, i) => (
              <li className={`notif-list__item notif-list__item--${n.tone}`} key={i}>
                <Icon name={n.icon} size={14} />
                <span>{n.title}</span>
              </li>
            ))}
          </ul>
        </div>

        <div className="panel-card">
          <div className="panel-card__header">
            <h3>Recent activity</h3>
            <span className="panel-card__meta panel-card__meta--dummy">Sample data</span>
          </div>
          <ActivityTimeline items={DUMMY_TIMELINE_DEALER} />
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Admin / Super Admin landing view                                   */
/* ------------------------------------------------------------------ */

export {
  STATUS_CARDS,
  DUMMY_TIMELINE_DEALER,
  DUMMY_NOTIFICATIONS,
  DUMMY_TASKS,
  DealerOverview,
};
