import PathBadge from "../../../ui/PathBadge/PathBadge";
import { CompactListSkeleton } from "../../../ui/Skeleton/PageSkeletons";
import { AlertCircleIcon, CheckCircleIcon, DotsCircleIcon } from "./icons";
import { scenarioFromLog, timelineDetailText } from "./timelineFormat";

/**
 * ActivityTimeline.jsx
 * -----------------------------------------------------------------------
 * A lead's integration activity timeline (sync events with their scenario).
 */

function ActivityTimeline({ timeline, loading }) {
  if (loading) {
    return (
      <li className="lead-detail__timeline-empty" aria-busy="true" style={{ listStyle: "none", padding: 0 }}>
        <CompactListSkeleton rows={3} />
      </li>
    );
  }
  if (!timeline || timeline.length === 0) {
    return <li className="lead-detail__timeline-empty">No activity recorded yet.</li>;
  }
  return timeline.map((entry, idx) => {
    const scenario = scenarioFromLog(entry);
    const detailText = timelineDetailText(entry);
    return (
      <li
        className={`lead-detail__timeline-item lead-detail__timeline-item--${scenario.tone}`}
        key={entry.ROWID || idx}
      >
        <span className={`lead-detail__timeline-dot lead-detail__timeline-dot--${scenario.tone}`}>
          {scenario.tone === "happy" ? (
            <CheckCircleIcon />
          ) : scenario.tone === "unhappy" ? (
            <AlertCircleIcon />
          ) : (
            <DotsCircleIcon />
          )}
        </span>
        <div>
          <div className="lead-detail__timeline-title-row">
            <p className="lead-detail__timeline-title">{scenario.label}</p>
            {scenario.id && (
              <PathBadge name={scenario.id} />
            )}
          </div>
          {detailText && <p className="lead-detail__timeline-detail">{detailText}</p>}
          <p className="lead-detail__timeline-time">{entry.created_at || "—"}</p>
        </div>
      </li>
    );
  });
}

/* ----------------------------------------------------------------
   Dealer Activity: what the dealer logged in their own CRM
------------------------------------------------------------------ */

export {
  ActivityTimeline,
};
