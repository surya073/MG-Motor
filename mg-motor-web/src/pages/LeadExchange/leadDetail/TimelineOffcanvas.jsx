import CloseButton from "../../../ui/CloseButton/CloseButton";
import { ClockIcon } from "../../../ui/icons";
import { ActivityTimeline } from "./ActivityTimeline";

/**
 * TimelineOffcanvas.jsx
 * -----------------------------------------------------------------------
 * Side panel with the lead's full activity timeline.
 */

function TimelineOffcanvas({ open, onClose, timeline, loading }) {
  return (
    <>
      <div
        className={`lead-detail__offcanvas-backdrop ${open ? "lead-detail__offcanvas-backdrop--open" : ""}`}
        onClick={onClose}
        aria-hidden={!open}
      />
      <aside
        className={`lead-detail__offcanvas ${open ? "lead-detail__offcanvas--open" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label="Full activity timeline"
      >
        <div className="lead-detail__offcanvas-header">
          <h3>
            <ClockIcon size={16} />
            Full Activity Timeline
          </h3>
          <CloseButton onClick={onClose} />
        </div>
        <div className="lead-detail__offcanvas-body">
          <ul className="lead-detail__timeline">
            <ActivityTimeline timeline={timeline} loading={loading} />
          </ul>
        </div>
      </aside>
    </>
  );
}

/* ----------------------------------------------------------------
   Delivery actions (admins): a lead whose delivery stopped.
     ACK_UNRESOLVED   the dealer accepted it without returning its id, so it
                      is never sent again; link the id from the dealer's CRM.
     RETRY_EXHAUSTED  automatic retries stopped; retry the delivery now.
------------------------------------------------------------------ */

export {
  TimelineOffcanvas,
};
