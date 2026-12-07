import { useEffect, useRef, useState } from "react";
import { Icon } from "./overviewUi";

/**
 * KpiCard.jsx
 * -----------------------------------------------------------------------
 * KPI stat card with its count-up animation.
 */

function useCountUp(target, duration = 700) {
  const [value, setValue] = useState(0);
  const fromRef = useRef(0);

  useEffect(() => {
    const from = fromRef.current;
    const to = Number(target) || 0;
    if (from === to) return;
    let raf;
    const start = performance.now();

    function tick(now) {
      const progress = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - progress, 3); // ease-out cubic
      setValue(Math.round(from + (to - from) * eased));
      if (progress < 1) raf = requestAnimationFrame(tick);
      else fromRef.current = to;
    }
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);

  return value;
}

/* ------------------------------------------------------------------ */
/* KpiCard — glassmorphism-lite stat card with a per-tone tinted       */
/* background, a faint watermark icon, an icon badge, an animated      */
/* value, and an optional delta pill. Reused by both dashboards; the   */
/* watermark and delta are opt-in via props so simpler call sites      */
/* (e.g. dealer status cards) don't have to supply them.               */
/* ------------------------------------------------------------------ */

function KpiCard({
  icon,
  label,
  value,
  suffix = "",
  tone = "neutral",
  meta,
  delta, // { direction: "up" | "down", value: "+6.25%" }
  deltaLabel = "vs last 30 days",
  onClick,
  accent = false,
  watermark, // icon name for the large background glyph; defaults to `icon`
}) {
  const animated = useCountUp(typeof value === "number" ? value : Number(value) || 0);
  const displayValue = typeof value === "number" || !Number.isNaN(Number(value)) ? animated : value;

  const Tag = onClick ? "button" : "div";
  return (
    <Tag
      type={onClick ? "button" : undefined}
      className={`kpi-card kpi-card--v2${accent ? " kpi-card--accent" : ""}${onClick ? " kpi-card--interactive" : ""}`}
      data-tone={tone}
      onClick={onClick}
    >
      <span className="kpi-card__dots" aria-hidden="true" />
      <Icon name={watermark || icon} size={76} className="kpi-card__watermark" />

      <div className="kpi-card__top">
        <span className={`kpi-card__icon kpi-card__icon--${tone}`}>
          <Icon name={icon} size={18} />
        </span>
        {onClick && <Icon name="chevron" size={14} className="kpi-card__chevron" />}
      </div>

      <p className="kpi-card__label">{label}</p>

      <div className="kpi-card__row">
        <span className="kpi-card__value">{displayValue}{suffix}</span>
      </div>

      {meta && <p className="kpi-card__meta">{meta}</p>}

      {delta && (
        <div className="kpi-card__delta-row">
          <span className={`kpi-card__delta kpi-card__delta--${delta.direction}`}>
            <span className="kpi-card__delta-arrow" aria-hidden="true">
              {delta.direction === "down" ? "↘" : "↗"}
            </span>
            {delta.value}
          </span>
          {deltaLabel && <span className="kpi-card__delta-caption">{deltaLabel}</span>}
        </div>
      )}
    </Tag>
  );
}

/* ------------------------------------------------------------------ */
/* Drawer — generic right-side detail panel. Any card, chart or row   */
/* on the dashboard can push content into this via openDrawer().      */
/* ------------------------------------------------------------------ */

export {
  useCountUp,
  KpiCard,
};
