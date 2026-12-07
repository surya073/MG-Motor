import { useEffect, useState } from "react";
import mgCarPng1 from "../../../assets/dashboardimgs/mgcarpng1.png";
import mgCarPng2 from "../../../assets/dashboardimgs/mgcarpng2.png";
import mgCarPng3 from "../../../assets/dashboardimgs/mgcarpng3.png";
import mgCarPng4 from "../../../assets/dashboardimgs/mgcarpng4.png";
import mgLogo from "../../../assets/images/logo-morris-garages.png";
import { Icon } from "./overviewUi";

/**
 * OverviewHero.jsx
 * -----------------------------------------------------------------------
 * The dashboard's hero banner: title, headline stats and the rotating MG car
 * images over the map.
 */

// Hero/backdrop artwork — used to give the two overview screens a bit of
// showroom feel instead of reading as a bare data grid.
//
// grayMgCarBg is still used as a faint corner watermark photo on one of
// the Admin panel cards (see AdminOverview) — unrelated to the hero.
// blueMgCarBg / skyBlueMgCarBg were the old hero background photos and
// are no longer used now that the hero is a flat dark graphic instead
// of a photo slideshow.

// Cutout PNGs the hero cycles through, floating in front of the glow —
// these must be transparent-background car cutouts, not full rectangular
// photos, or the car will show a visible box edge over the glow/map.
const HERO_CAR_CUTOUTS = [mgCarPng1, mgCarPng2, mgCarPng3, mgCarPng4];

const SLIDE_DURATION_MS = 7000;

const MAP_DOTS = [
  { x: 60, y: 90 }, { x: 90, y: 70 }, { x: 120, y: 100 }, { x: 150, y: 60 },
  { x: 180, y: 85 }, { x: 40, y: 130 }, { x: 100, y: 140 }, { x: 200, y: 40 },
  { x: 230, y: 95 }, { x: 70, y: 160 }, { x: 160, y: 130 }, { x: 210, y: 150 },
];

const MAP_HOTSPOTS = [
  { x: 60, y: 90 }, { x: 150, y: 60 }, { x: 210, y: 150 }, { x: 40, y: 130 },
];

function OverviewHero({ eyebrow, title, titleAccent, subtitle, stats = [] }) {
  const [activeIdx, setActiveIdx] = useState(0);

  useEffect(() => {
    const id = setInterval(() => {
      setActiveIdx((i) => (i + 1) % HERO_CAR_CUTOUTS.length);
    }, SLIDE_DURATION_MS);
    return () => clearInterval(id);
  }, []);

  return (
    <div className="overview-hero">
      <div className="overview-hero__map" aria-hidden="true">
        <svg viewBox="0 0 260 200" preserveAspectRatio="xMidYMid slice">
          {MAP_DOTS.map((d, i) => (
            <circle key={i} cx={d.x} cy={d.y} r="1.4" className="overview-hero__map-dot" />
          ))}
          {MAP_HOTSPOTS.map((h, i) => (
            <g key={i}>
              <line x1={h.x} y1={h.y} x2={130} y2={100} className="overview-hero__map-line" />
              <circle cx={h.x} cy={h.y} r="3" className="overview-hero__map-hotspot" />
            </g>
          ))}
        </svg>
      </div>

      <div className="overview-hero__glow" aria-hidden="true" />

      <div className="overview-hero__car-wrap" aria-hidden="true">
        {HERO_CAR_CUTOUTS.map((src, i) => (
          <img
            key={src}
            src={src}
            alt=""
            className={
              "overview-hero__car" + (i === activeIdx ? " overview-hero__car--active" : "")
            }
          />
        ))}
      </div>

      <div className="overview-hero__content">
        <div className="overview-hero__text-in">
          <span className="overview-hero__eyebrow">
            {eyebrow}
            <span className="overview-hero__eyebrow-rule" aria-hidden="true" />
          </span>

          <h1 className="overview-hero__title">
            <span className="overview-hero__title-line">{title}</span>
            {titleAccent && (
              <span className="overview-hero__title-line overview-hero__title-line--accent">
                {titleAccent}
              </span>
            )}
          </h1>

          <p className="overview-hero__subtitle">{subtitle}</p>

          {stats.length > 0 && (
            <div className="overview-hero__stats">
              {stats.map((s) => (
                <div className="overview-hero__stat" key={s.label}>
                  <span className={`overview-hero__stat-icon overview-hero__stat-icon--${s.tone || "neutral"}`}>
                    <Icon name={s.icon} size={16} />
                  </span>
                  <span className="overview-hero__stat-text">
                    <strong>{s.value}</strong>
                    <span>{s.label}</span>
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <img src={mgLogo} alt="MG Motor" className="overview-hero__logo" />

      <div className="overview-hero__dots" role="tablist" aria-label="Hero slide">
        {HERO_CAR_CUTOUTS.map((_, i) => (
          <span
            key={i}
            className={"overview-hero__dot" + (i === activeIdx ? " overview-hero__dot--active" : "")}
            role="tab"
            aria-selected={i === activeIdx}
          />
        ))}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* useCountUp — lightweight number animation for KPI values.          */
/* Design-ready: purely cosmetic, no data dependency.                 */
/* ------------------------------------------------------------------ */

export {
  HERO_CAR_CUTOUTS,
  SLIDE_DURATION_MS,
  MAP_DOTS,
  MAP_HOTSPOTS,
  OverviewHero,
};
