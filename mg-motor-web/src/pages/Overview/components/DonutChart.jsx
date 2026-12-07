import { useState } from "react";

/**
 * DonutChart.jsx
 * -----------------------------------------------------------------------
 * SVG donut chart with its legend.
 */

/**
 * polarToCartesian / describeDonutWedge — small geometry helpers that turn
 * "this segment covers X% to Y% of the ring" into an SVG <path> `d` string
 * for a solid, filled annular wedge (outer arc, straight edge in, inner
 * arc back, straight edge out, close). 0° is at the top (12 o'clock),
 * increasing clockwise, matching how the legend/percentages read.
 */
function polarToCartesian(cx, cy, r, angleDeg) {
  const angleRad = ((angleDeg - 90) * Math.PI) / 180;
  return { x: cx + r * Math.cos(angleRad), y: cy + r * Math.sin(angleRad) };
}

function describeDonutWedge(cx, cy, innerR, outerR, startAngle, endAngle) {
  // Guard the "one segment covers the whole ring" edge case: a 360°
  // sweep degenerates in the arc-flag math below, so split it into two
  // 180° halves instead.
  if (endAngle - startAngle >= 359.999) {
    const mid = startAngle + 180;
    return [
      describeDonutWedge(cx, cy, innerR, outerR, startAngle, mid),
      describeDonutWedge(cx, cy, innerR, outerR, mid, endAngle),
    ].join(" ");
  }

  const startOuter = polarToCartesian(cx, cy, outerR, endAngle);
  const endOuter = polarToCartesian(cx, cy, outerR, startAngle);
  const startInner = polarToCartesian(cx, cy, innerR, endAngle);
  const endInner = polarToCartesian(cx, cy, innerR, startAngle);
  const largeArc = endAngle - startAngle > 180 ? 1 : 0;

  return [
    "M", startOuter.x, startOuter.y,
    "A", outerR, outerR, 0, largeArc, 0, endOuter.x, endOuter.y,
    "L", endInner.x, endInner.y,
    "A", innerR, innerR, 0, largeArc, 1, startInner.x, startInner.y,
    "Z",
  ].join(" ");
}

/*
 * DonutChart — solid filled wedges, not stroked/dashed circles.
 *
 * The previous version stacked six full <circle> elements and used
 * strokeDasharray/strokeDashoffset/pathLength plus a `rotate(...)`
 * transform to make each one *look* like it only covers part of the
 * ring. That's a common technique, but it depends on several finicky
 * things lining up (pathLength support on <circle>, transform-origin
 * behavior on SVG elements combined with a presentation-attribute
 * `transform`) — and evidently something in this app's rendering
 * environment wasn't honoring it, which is why the ring kept coming
 * back empty no matter what color the stroke was set to.
 *
 * This version sidesteps all of that: each segment is computed as an
 * actual annular wedge shape (outer arc + inner arc) and filled
 * directly with its color. There's no stroke, no dasharray, no
 * rotation — just a shape with a fill, which every SVG renderer
 * handles the same way.
 */
function DonutChart({ segments, size = 176, strokeWidth = 26 }) {
  const [activeKey, setActiveKey] = useState(null);
  const total = segments.reduce((sum, s) => sum + s.value, 0);
  const outerRadius = size / 2 - 4; // leave 4px breathing room so the hover "pop" never clips
  const innerRadius = outerRadius - strokeWidth;
  const cx = size / 2;
  const cy = size / 2;
  const popOut = 5; // px the active wedge grows outward/inward on hover

  let cumulativeAngle = 0;
  const arcs = segments
    .map((s) => {
      const pct = total > 0 ? s.value / total : 0;
      const startAngle = cumulativeAngle;
      const endAngle = cumulativeAngle + pct * 360;
      cumulativeAngle = endAngle;
      return { ...s, pct, startAngle, endAngle };
    })
    .filter((arc) => arc.pct > 0); // zero-value segments have no shape to draw/hover

  // Draw the active wedge last so its "pop" shadow isn't tucked behind
  // its neighbours, without ever touching a CSS transform (see note below).
  const orderedArcs = activeKey
    ? [...arcs.filter((a) => a.key !== activeKey), ...arcs.filter((a) => a.key === activeKey)]
    : arcs;

  const active = activeKey ? segments.find((s) => s.key === activeKey) : null;
  const centerLabel = active ? active.label : "Total leads";
  const centerValue = active ? active.value : total;

  return (
    <div className="donut">
      <svg
        className="donut__svg"
        viewBox={`0 0 ${size} ${size}`}
        width={size}
        height={size}
        role="img"
        aria-label="Lead status distribution"
      >
        {/* Faint full-ring track underneath, so any uncovered share (leads
            in a status outside this list) still reads as "ring", not gaps. */}
        <circle
          cx={cx}
          cy={cy}
          r={(innerRadius + outerRadius) / 2}
          fill="none"
          style={{ stroke: "var(--color-surface-alt, #E5E7EB)" }}
          strokeWidth={strokeWidth}
        />

        {orderedArcs.map((arc) => {
          const isActive = activeKey === arc.key;
          // Growing the wedge's own outer/inner radius (rather than a CSS
          // `transform: scale()`) is what actually fixes the hover pop:
          // an annular wedge's bounding box is never centred on the donut,
          // so scaling it from `transform-origin: center` (fill-box) drags
          // the shape sideways instead of growing it in place. Recomputing
          // the path with a slightly larger radius keeps the same centre
          // and pivot the whole time, so it reads as a clean pop, not a skew.
          const r0 = isActive ? innerRadius - popOut * 0.4 : innerRadius;
          const r1 = isActive ? outerRadius + popOut : outerRadius;
          return (
            <path
              key={arc.key}
              d={describeDonutWedge(cx, cy, r0, r1, arc.startAngle, arc.endAngle)}
              className={`donut__segment${isActive ? " donut__segment--active" : ""}`}
              style={{
                fill: arc.color,
                opacity: activeKey && !isActive ? 0.35 : 1,
              }}
              onMouseEnter={() => setActiveKey(arc.key)}
              onMouseLeave={() => setActiveKey(null)}
              tabIndex={0}
              onFocus={() => setActiveKey(arc.key)}
              onBlur={() => setActiveKey(null)}
            >
              <title>{`${arc.label}: ${arc.value} (${Math.round(arc.pct * 100)}%)`}</title>
            </path>
          );
        })}
      </svg>
      <div className="donut__center">
        <span className="donut__center-value">{centerValue}</span>
        <span className="donut__center-label">{centerLabel}</span>
      </div>
    </div>
  );
}

function DonutLegend({ segments, total, onSelect }) {
  const [activeKey, setActiveKey] = useState(null);
  return (
    <ul className="donut-legend">
      {segments.map((s) => {
        const pct = total > 0 ? Math.round((s.value / total) * 100) : 0;
        return (
          <li
            key={s.key}
            className={`donut-legend__item${activeKey === s.key ? " donut-legend__item--active" : ""}${onSelect ? " donut-legend__item--clickable" : ""}`}
            onMouseEnter={() => setActiveKey(s.key)}
            onMouseLeave={() => setActiveKey(null)}
            onClick={() => onSelect && onSelect(s)}
          >
            <span className="donut-legend__dot" style={{ backgroundColor: s.color }} />
            <span className="donut-legend__label">{s.label}</span>
            <span className="donut-legend__value">{s.value}</span>
            <span className="donut-legend__pct">{pct}%</span>
          </li>
        );
      })}
    </ul>
  );
}

export {
  polarToCartesian,
  describeDonutWedge,
  DonutChart,
  DonutLegend,
};
