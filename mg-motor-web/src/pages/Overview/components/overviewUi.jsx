import { useState } from "react";

/**
 * overviewUi.jsx
 * -----------------------------------------------------------------------
 * Shared building blocks of the Overview dashboard: the icon set, empty-state
 * placeholder, fade-in image, and the dashboard's injected CSS.
 */

const ICONS = {
  spark: "M12 2l1.6 5.6L19 9l-5.4 1.4L12 16l-1.6-5.6L5 9l5.4-1.4L12 2z",
  phone: "M6.6 10.8c1.4 2.8 3.8 5.2 6.6 6.6l2.2-2.2c.3-.3.7-.4 1-.2 1.1.4 2.3.6 3.6.6.6 0 1 .4 1 1V20c0 .6-.4 1-1 1C10.6 21 3 13.4 3 4c0-.6.4-1 1-1h3.4c.6 0 1 .4 1 1 0 1.3.2 2.5.6 3.6.1.4 0 .8-.2 1L6.6 10.8z",
  car: "M5 17h14M5 17a2 2 0 100-4 2 2 0 000 4zM19 17a2 2 0 100-4 2 2 0 000 4zM5 13l1.5-4.5A2 2 0 018.4 7h7.2a2 2 0 011.9 1.5L19 13H5z",
  doc: "M8 3h5l5 5v13a1 1 0 01-1 1H8a1 1 0 01-1-1V4a1 1 0 011-1zM13 3v5h5",
  check: "M20 6L9 17l-5-5",
  x: "M18 6L6 18M6 6l12 12",
  users: "M17 21v-2a4 4 0 00-4-4H7a4 4 0 00-4 4v2M9.5 11a4 4 0 100-8 4 4 0 000 8zM23 21v-2a4 4 0 00-3-3.87M16 3.13a4 4 0 010 7.75",
  trending: "M23 6l-9.5 9.5-5-5L1 18M17 6h6v6",
  clock: "M12 22a10 10 0 100-20 10 10 0 000 20zM12 6v6l4 2",
  refresh: "M23 4v6h-6M1 20v-6h6M3.5 9a9 9 0 0114.9-3.4L23 10M1 14l4.6 4.4A9 9 0 0020.5 15",
  bell: "M18 8a6 6 0 10-12 0c0 7-3 9-3 9h18s-3-2-3-9zM13.7 21a2 2 0 01-3.4 0",
  chat: "M21 11.5a8.4 8.4 0 01-1 4 8.5 8.5 0 01-7.5 4.5 8.4 8.4 0 01-4-1L3 20l1-5.5a8.4 8.4 0 01-1-4 8.5 8.5 0 014.5-7.5 8.4 8.4 0 014-1h.5a8.5 8.5 0 018 8v.5z",
  zap: "M13 2L3 14h7l-1 8 10-12h-7l1-8z",
  calendar: "M8 2v4M16 2v4M3 9h18M4 5h16a1 1 0 011 1v14a1 1 0 01-1 1H4a1 1 0 01-1-1V6a1 1 0 011-1z",
  alert: "M12 9v4M12 17h.01M10.3 3.9L1.8 18a1 1 0 00.9 1.5h18.6a1 1 0 00.9-1.5L13.7 3.9a1 1 0 00-1.7 0z",
  send: "M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z",
  chevron: "M9 18l6-6-6-6",
  chevronDown: "M6 9l6 6 6-6",
  search: "M11 19a8 8 0 100-16 8 8 0 000 16zM21 21l-4.35-4.35",
  building: "M3 21h18M6 21V7l6-4 6 4v14M9 9h1M9 13h1M9 17h1M14 9h1M14 13h1M14 17h1",
  download: "M12 3v11m0 0l-4-4m4 4l4-4M4 20h16",
  pencil: "M12 20h9M16.5 3.5a2.12 2.12 0 013 3L7 19l-4 1 1-4L16.5 3.5z",
  trophy: "M8 21h8M12 17v4M7 4h10v4a5 5 0 01-10 0V4zM7 5H4a3 3 0 003 3M17 5h3a3 3 0 01-3 3",
  mic: "M12 1a3 3 0 00-3 3v8a3 3 0 006 0V4a3 3 0 00-3-3zM19 10v1a7 7 0 01-14 0v-1M12 18v4m-4 0h8",
  square: "M5 5h14v14H5z",
  volume: "M11 5L6 9H2v6h4l5 4V5zM19.07 4.93a10 10 0 010 14.14M15.54 8.46a5 5 0 010 7.07",
};

function Icon({ name, size = 18, className = "" }) {
  const d = ICONS[name] || ICONS.spark;
  return (
    <svg
      className={`icon ${className}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={d} />
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* EmptyPlaceholder — shared empty state so no card ever renders as a  */
/* bare line of text. Purely presentational.                           */
/* ------------------------------------------------------------------ */

function EmptyPlaceholder({ icon = "spark", title, hint, compact = false }) {
  return (
    <div className={`ov-empty${compact ? " ov-empty--compact" : ""}`} role="status">
      <span className="ov-empty__icon"><Icon name={icon} size={compact ? 18 : 22} /></span>
      <p className="ov-empty__title">{title}</p>
      {hint && <p className="ov-empty__hint">{hint}</p>}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Layout polish for this page — scoped to .overview / .health-panel   */
/* and rendered inline so the improvements live entirely in this file. */
/* Uses the app's existing design tokens only.                         */
/* ------------------------------------------------------------------ */

const OVERVIEW_UI_CSS = `
.overview, .health-panel { display: flex; flex-direction: column; gap: var(--space-5, 20px); }
.health-panel { min-width: 0; }

/* Equal-height, aligned card rows */
.overview .overview__mid,
.health-panel .monitoring-grid { align-items: stretch; }
.overview .overview__mid > .panel-card,
.health-panel .monitoring-grid > * { display: flex; flex-direction: column; }
.overview .overview__mid > .panel-card > .panel-card__header { flex: 0 0 auto; }
.health-panel .process-path-card-grid { grid-auto-rows: 1fr; align-items: stretch; }
.health-panel .process-path-card-grid > * { height: 100%; }
.overview .overview__kpis { grid-auto-rows: 1fr; align-items: stretch; }
.overview .overview__kpis > .kpi-card { height: 100%; }

/* The filter card holds popups (date picker, dropdown). Cards use backdrop-filter, so each one
   is its own stacking context; lift this one above the cards below so its popups are never covered. */
.health-panel .health-panel__filters { position: relative; z-index: 6; overflow: visible; }

/* "Partial data" tag shown when the selected range has more events than one fetch covers */
.health-panel__partial {
  display: inline-flex; align-items: center; gap: 4px; margin-left: 8px; padding: 2px 8px;
  border-radius: var(--radius-full); font-size: 11px; font-weight: 600; cursor: help;
  color: var(--color-warning); background: var(--color-warning-soft);
  border: 1px solid color-mix(in srgb, var(--color-warning) 35%, transparent);
}

/* Card headers */
.overview .panel-card__header,
.health-panel .panel-card__header {
  display: flex; align-items: flex-start; justify-content: space-between;
  gap: var(--space-3, 12px); flex-wrap: wrap; margin-bottom: var(--space-4, 16px);
}
.overview .panel-card__header h3,
.health-panel .panel-card__header h3 { margin: 0; line-height: 1.3; letter-spacing: -0.01em; }
.overview .panel-card__meta,
.health-panel .panel-card__meta { font-size: var(--fs-xs, 12px); color: var(--color-text-muted); }

/* Empty + loading states */
.ov-empty {
  flex: 1 1 auto; display: flex; flex-direction: column; align-items: center; justify-content: center;
  text-align: center; gap: 6px; min-height: 180px; padding: var(--space-5, 20px) var(--space-4, 16px);
  border: 1px dashed var(--color-border, #E5E7EB); border-radius: var(--radius-md, 10px);
  background: var(--color-surface, transparent);
}
.ov-empty--compact { min-height: 120px; padding: var(--space-4, 16px); }
.ov-empty__icon {
  display: inline-flex; align-items: center; justify-content: center; width: 44px; height: 44px;
  border-radius: 50%; background: var(--color-surface-alt, #F3F4F6); color: var(--color-text-muted, #9CA3AF);
}
.ov-empty--compact .ov-empty__icon { width: 36px; height: 36px; }
.ov-empty__title { margin: 4px 0 0; font-size: var(--fs-sm, 14px); font-weight: 600; color: var(--color-text-secondary, #4B5563); }
.ov-empty__hint { margin: 0; max-width: 34ch; font-size: var(--fs-xs, 12px); color: var(--color-text-muted, #9CA3AF); line-height: 1.5; }
.ov-card-skeleton { display: flex; flex-direction: column; gap: 12px; padding: var(--space-2, 8px) 0; flex: 1 1 auto; }
.ov-state-error { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; border: 1px solid var(--color-danger, #DC2626); border-radius: var(--radius-md, 10px); }

/* Tables scroll instead of squashing */
.overview .overview__table table { width: 100%; min-width: 640px; }
.overview .overview__table td, .overview .overview__table th { white-space: nowrap; }

/* Lists: consistent row rhythm */
.overview .dealer-list__item, .overview .task-list__item, .overview .notif-list__item { min-height: 48px; }

/* Responsive */
@media (max-width: 1024px) {
  .overview .overview__mid > .panel-card,
}
@media (max-width: 900px) {
  .overview .overview__mid { grid-template-columns: 1fr; }
  .overview .overview__mid > .panel-card { min-height: 0; }
}
@media (max-width: 640px) {
  .overview, .health-panel { gap: var(--space-4, 16px); }
  .overview .panel-card, .health-panel .panel-card { padding: var(--space-4, 16px); }
  .overview .overview__kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--space-3, 12px); }
  .health-panel .process-path-card-grid { grid-template-columns: 1fr; }
  .health-panel .monitoring-grid { grid-template-columns: 1fr; }
  .ov-empty { min-height: 150px; }
}
`;

function OverviewUiStyles() {
  return <style data-overview-ui>{OVERVIEW_UI_CSS}</style>;
}

/* ------------------------------------------------------------------ */
/* FadeImage — plain <img> with a shimmer placeholder underneath until */
/* it finishes loading, so photography never pops in with a hard cut. */
/* ------------------------------------------------------------------ */

function FadeImage({ src, alt = "", className = "" }) {
  const [loaded, setLoaded] = useState(false);
  return (
    <span className={`fade-img ${className}`}>
      {!loaded && <span className="fade-img__placeholder" aria-hidden="true" />}
      <img
        src={src}
        alt={alt}
        className={`fade-img__el${loaded ? " fade-img__el--visible" : ""}`}
        onLoad={() => setLoaded(true)}
        loading="lazy"
      />
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* OverviewHero — the network-overview strip at the top of both       */
/* dashboards: flat dark background, a pulsing dot-map with           */
/* connection lines, a red glow wedge, a floating car cutout that     */
/* cycles on a timer, a gradient two-line title, stat badges, the MG  */
/* logo, and a row of pagination dots tracking the active cutout.     */
/* ------------------------------------------------------------------ */

export {
  ICONS,
  Icon,
  EmptyPlaceholder,
  OVERVIEW_UI_CSS,
  OverviewUiStyles,
  FadeImage,
};
