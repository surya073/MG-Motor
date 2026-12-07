import { useEffect } from "react";
import CloseButton from "../../../ui/CloseButton/CloseButton";
import { EmptyPlaceholder, Icon } from "./overviewUi";

/**
 * Drawer.jsx
 * -----------------------------------------------------------------------
 * The dashboard's side drawer, its stat rows and the activity timeline shown in it.
 */

function Drawer({ open, onClose, title, subtitle, children }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  return (
    <>
      <div className={`drawer-backdrop${open ? " drawer-backdrop--visible" : ""}`} onClick={onClose} />
      <aside className={`drawer${open ? " drawer--open" : ""}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="drawer__header">
          <div>
            <h3 className="drawer__title">{title}</h3>
            {subtitle && <p className="drawer__subtitle">{subtitle}</p>}
          </div>
          <CloseButton onClick={onClose} label="Close panel" />
        </div>
        <div className="drawer__body">{children}</div>
      </aside>
    </>
  );
}

/** Small reusable stat block used inside drawers. */
function DrawerStat({ label, value }) {
  return (
    <div className="drawer-stat">
      <span className="drawer-stat__value">{value}</span>
      <span className="drawer-stat__label">{label}</span>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* ActivityTimeline — reusable timeline used by both dashboards.      */
/* Admin side is now fed real sync_logs events (see AdminOverview);   */
/* dealer side still uses DUMMY_TIMELINE_DEALER until per-lead event  */
/* history exists.                                                    */
/* ------------------------------------------------------------------ */

function ActivityTimeline({ items }) {
  if (!items || items.length === 0) {
    return <EmptyPlaceholder compact icon="clock" title="No recent activity" hint="Updates on your leads will show up here." />;
  }
  return (
    <ul className="timeline">
      {items.map((item, i) => (
        <li className="timeline__item" key={i}>
          <span className={`timeline__icon timeline__icon--${item.tone || "neutral"}`}>
            <Icon name={item.icon} size={14} />
          </span>
          <div className="timeline__content">
            <p className="timeline__title">{item.title}</p>
            <p className="timeline__meta">{item.meta}</p>
          </div>
          <span className="timeline__time mono">{item.time}</span>
        </li>
      ))}
    </ul>
  );
}

/* ------------------------------------------------------------------ */
/* DonutChart — stroke color is now set via inline `style` instead of */
/* the SVG `stroke` attribute. SVG presentation attributes have the   */
/* lowest possible CSS specificity, so any global rule touching       */
/* `circle` or `svg` (resets, icon-system styles, etc.) can silently  */
/* override it and leave the ring colorless even though the legend    */
/* (which already used inline style) renders fine. Also switched to   */
/* pathLength="100" so dasharray/dashoffset are plain percentages —   */
/* removes circumference math as a possible source of bugs too.       */
/* ------------------------------------------------------------------ */

export {
  Drawer,
  DrawerStat,
  ActivityTimeline,
};
