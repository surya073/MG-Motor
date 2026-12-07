import { useMemo, useState } from "react";
import { Activity, Bot, TrendingUp, UserRound } from "lucide-react";
import { CompactListSkeleton } from "../../../ui/Skeleton/PageSkeletons";
import { MailIcon, NoteIcon, PhoneIcon, UserIcon } from "../../../ui/icons";
import {
  LONG_DESCRIPTION,
  activityKind,
  dayKey,
  dayLabel,
  dealerActivityLabel,
  formatDealerActivityTime,
  timeAgo,
  timeOnly,
  toDate,
} from "./dealerActivity";

/**
 * DealerActivityPanel.jsx
 * -----------------------------------------------------------------------
 * Dealer CRM activities on a lead: icon, list, and the grouped-by-day panel
 * with expected follow-ups.
 */

function DealerActivityIcon({ type }) {
  const key = String(type || "").toLowerCase();
  if (key === "phone") return <PhoneIcon size={13} />;
  if (key === "email") return <MailIcon size={13} />;
  if (key === "in_person") return <UserIcon size={13} />;
  return <NoteIcon size={13} />;
}

// The compact list on the lead page; "View full" opens DealerActivityPanel in a modal.
function DealerActivityList({ activities, loading, followUps = {} }) {
  if (loading) {
    return (
      <li className="lead-detail__timeline-empty" aria-busy="true" style={{ listStyle: "none", padding: 0 }}>
        <CompactListSkeleton rows={2} />
      </li>
    );
  }
  if (!activities || activities.length === 0) {
    return <li className="lead-detail__timeline-empty">No calls, messages or notes from the dealer yet.</li>;
  }
  // Newest first: the latest contact attempt is what an operator looks for.
  return [...activities].reverse().map((activity) => (
    <li className="lead-detail__timeline-item lead-detail__timeline-item--neutral" key={activity.id}>
      <span className="lead-detail__timeline-dot lead-detail__timeline-dot--neutral">
        <DealerActivityIcon type={activity.event_type} />
      </span>
      <div>
        <div className="lead-detail__timeline-title-row">
          <p className="lead-detail__timeline-title">{dealerActivityLabel(activity.event_type)}</p>
          {activity.user_name && <span className="lead-detail__timeline-badge lead-detail__timeline-badge--neutral">{activity.user_name}</span>}
          {followUps[activity.id] && (
            <span className="lead-detail__timeline-badge lead-detail__timeline-badge--followup" title="This activity moved MG's Enquiry Status">
              Triggered {followUps[activity.id]}
            </span>
          )}
        </div>
        {activity.description && <p className="lead-detail__timeline-detail">{activity.description}</p>}
        <p className="lead-detail__timeline-time">{formatDealerActivityTime(activity.created_at)}</p>
      </div>
    </li>
  ));
}

/* ----------------------------------------------------------------
   Dealer Activity panel (in the "View full" modal): summary, type filter, day groups
------------------------------------------------------------------ */

function DealerActivityItem({ activity, followUp }) {
  const [expanded, setExpanded] = useState(false);
  const kind = activityKind(activity.event_type);
  const at = toDate(activity.created_at);
  const text = activity.description || "";
  const long = text.length > LONG_DESCRIPTION;
  return (
    <li className={`dact__item${followUp ? " dact__item--trigger" : ""}`}>
      <span className={`dact__icon dact__icon--${kind.tone}`} aria-hidden="true">
        <kind.Icon size={15} strokeWidth={2} />
      </span>
      <div className="dact__body">
        <div className="dact__row">
          <span className="dact__kind">{kind.label}</span>
          {activity.user_name ? (
            <span className="dact__who">
              <UserRound size={12} aria-hidden="true" /> {activity.user_name}
            </span>
          ) : (
            <span className="dact__who dact__who--auto" title="Logged by the dealer's system, not a person">
              <Bot size={12} aria-hidden="true" /> Automated
            </span>
          )}
          {followUp && (
            <span className="dact__followup" title="This activity moved MG's Enquiry Status">
              <TrendingUp size={12} aria-hidden="true" /> Triggered {followUp}
            </span>
          )}
          <time className="dact__time" dateTime={activity.created_at || undefined} title={formatDealerActivityTime(activity.created_at)}>
            {at ? timeOnly(at) : "—"}
          </time>
        </div>
        {text && (
          <p className={`dact__text${long && !expanded ? " dact__text--clamped" : ""}`}>{text}</p>
        )}
        {long && (
          <button type="button" className="dact__more" onClick={() => setExpanded((v) => !v)}>
            {expanded ? "Show less" : "Show more"}
          </button>
        )}
      </div>
    </li>
  );
}

function DealerActivityPanel({ activities, loading, followUps = {} }) {
  const [filter, setFilter] = useState("all");
  // Newest first: the latest contact attempt is what an operator looks for.
  const sorted = useMemo(
    () => [...(activities || [])].sort((a, b) => (toDate(b.created_at)?.getTime() || 0) - (toDate(a.created_at)?.getTime() || 0)),
    [activities]
  );
  const counts = useMemo(() => {
    const map = new Map();
    sorted.forEach((a) => {
      const kind = activityKind(a.event_type);
      const entry = map.get(kind.key) || { ...kind, count: 0 };
      entry.count += 1;
      map.set(kind.key, entry);
    });
    return [...map.values()].sort((a, b) => b.count - a.count);
  }, [sorted]);

  if (loading) return <CompactListSkeleton rows={3} />;
  if (sorted.length === 0) {
    return (
      <div className="dact__empty">
        <Activity size={18} aria-hidden="true" />
        <p>No calls, messages or notes from the dealer yet.</p>
      </div>
    );
  }

  const visible = filter === "all" ? sorted : sorted.filter((a) => activityKind(a.event_type).key === filter);
  const groups = [];
  visible.forEach((activity) => {
    const at = toDate(activity.created_at);
    const key = at ? dayKey(at) : "unknown";
    let group = groups[groups.length - 1];
    if (!group || group.key !== key) {
      group = { key, label: at ? dayLabel(at) : "Date unknown", items: [] };
      groups.push(group);
    }
    group.items.push(activity);
  });

  const first = toDate(sorted[sorted.length - 1].created_at);
  const latest = toDate(sorted[0].created_at);
  const people = new Set(sorted.map((a) => a.user_name).filter(Boolean));

  return (
    <div className="dact">
      <div className="dact__summary">
        <div className="dact__stat">
          <span className="dact__stat-label">First contact</span>
          <span className="dact__stat-value">{first ? formatDealerActivityTime(first) : "—"}</span>
        </div>
        <div className="dact__stat">
          <span className="dact__stat-label">Latest activity</span>
          <span className="dact__stat-value">
            {latest ? timeAgo(latest) : "—"}
            {latest && <span className="dact__stat-sub">{formatDealerActivityTime(latest)}</span>}
          </span>
        </div>
        <div className="dact__stat">
          <span className="dact__stat-label">Dealer staff</span>
          <span className="dact__stat-value">{people.size ? [...people].join(", ") : "Automated only"}</span>
        </div>
      </div>

      <div className="dact__filters" role="group" aria-label="Filter dealer activity by type">
        <button type="button" className={`dact__chip${filter === "all" ? " is-active" : ""}`} aria-pressed={filter === "all"} onClick={() => setFilter("all")}>
          All <span className="dact__chip-count">{sorted.length}</span>
        </button>
        {counts.map((kind) => (
          <button
            key={kind.key}
            type="button"
            className={`dact__chip dact__chip--${kind.tone}${filter === kind.key ? " is-active" : ""}`}
            aria-pressed={filter === kind.key}
            onClick={() => setFilter(filter === kind.key ? "all" : kind.key)}
          >
            <kind.Icon size={13} aria-hidden="true" /> {kind.plural} <span className="dact__chip-count">{kind.count}</span>
          </button>
        ))}
      </div>

      <div className="dact__scroll">
        {groups.length === 0 ? (
          <p className="dact__none">No activity of this type.</p>
        ) : (
          groups.map((group) => (
            <section key={group.key} className="dact__day" aria-label={group.label}>
              <h4 className="dact__day-label">
                {group.label} <span>{group.items.length}</span>
              </h4>
              <ul className="dact__list">
                {group.items.map((activity) => (
                  <DealerActivityItem key={activity.id} activity={activity} followUp={followUps[activity.id]} />
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </div>
  );
}

export {
  DealerActivityIcon,
  DealerActivityList,
  DealerActivityItem,
  DealerActivityPanel,
};
