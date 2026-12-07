import { useMemo, useState } from "react";
import { EmptyPlaceholder, Icon } from "./overviewUi";

/**
 * SyncTrendChart.jsx
 * -----------------------------------------------------------------------
 * Line chart of recent sync runs (success vs. failure), with a run-count selector.
 */

/** zigzagPath — plain point-to-point line, no curve smoothing. */
function zigzagPath(coords) {
  if (coords.length === 0) return "";
  return coords.map((c, i) => `${i === 0 ? "M" : "L"} ${c.x} ${c.y}`).join(" ");
}

/**
 * niceCeiling — rounds a value up to a "friendly" axis ceiling
 * (1 / 2 / 5 × a power of ten), so the y-axis reads 0/20/40/60/80/100
 * style numbers instead of an arbitrary max like "87".
 */
function niceCeiling(value) {
  if (value <= 0) return 10;
  const magnitude = Math.pow(10, Math.floor(Math.log10(value)));
  const normalized = value / magnitude;
  const niceNormalized = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10;
  return niceNormalized * magnitude;
}

/**
 * Sync volume trend — plots real fetched/inserted/updated/failed
 * counts from a dedicated, deeper sync_logs fetch (see AdminOverview's
 * `trendLogs` state, pulled via adminDashboardService.syncLogs({limit: 50})
 * rather than the 5-row dashboard summary). No dummy data: every point
 * and every stat tile is derived from actual sync_logs rows.
 *
 * Layout: icon-badge header with a range dropdown + refresh button,
 * a row of 4 stat tiles, an axis-labelled area/line chart with light
 * gridlines, and a footer with a legend plus edit/export actions.
 */
const SYNC_RUN_OPTIONS = [10, 20, 50];

function SyncTrendChart({ logs }) {
  const [hoverIdx, setHoverIdx] = useState(null);
  const [runsOpen, setRunsOpen] = useState(false);
  const [runsLimit, setRunsLimit] = useState(20);

  const points = useMemo(() => {
    return [...logs]
      .slice(0, runsLimit)
      .reverse()
      .map((log) => ({
        label: log.start_time,
        fetched: Number(log.total_records_fetched) || 0,
        inserted: Number(log.records_inserted) || 0,
        updated: Number(log.records_updated) || 0,
        failed: Number(log.records_failed) || 0,
        status: log.status,
        trigger: log.sync_trigger,
        type: log.sync_type,
      }));
  }, [logs, runsLimit]);

  if (points.length === 0) {
    return (
      <EmptyPlaceholder
        icon="trending"
        title="No sync runs recorded yet"
        hint="Sync volume and success rate will appear here after the first run."
      />
    );
  }

  const totalRuns = points.length;
  const successRuns = points.filter((p) => p.status === "Success").length;
  const successRate = Math.round((successRuns / totalRuns) * 100);
  const totalFailed = points.reduce((sum, p) => sum + p.failed, 0);
  const avgFetched = Math.round(points.reduce((sum, p) => sum + p.fetched, 0) / totalRuns);

  const width = 640;
  const height = 220;
  const padX = 8;
  const padTop = 10;
  const padBottom = 28;
  const maxVal = Math.max(1, ...points.map((p) => p.fetched));
  const axisMax = niceCeiling(maxVal);
  const gridSteps = 5; // draws 6 gridlines: 0, 20%, 40%, 60%, 80%, 100% of axisMax

  const xFor = (i) => (points.length === 1
    ? width / 2
    : padX + (i / (points.length - 1)) * (width - padX * 2));
  const yFor = (val) => padTop + (1 - val / axisMax) * (height - padTop - padBottom);

  const coords = points.map((p, i) => ({ ...p, x: xFor(i), y: yFor(p.fetched) }));
  const linePath = zigzagPath(coords);
  const areaPath = `${linePath} L ${coords[coords.length - 1].x} ${height - padBottom} L ${coords[0].x} ${height - padBottom} Z`;

  const statusColor = (status) =>
    status === "Success" ? "var(--color-success)" : status === "Partial" ? "var(--color-warning)" : "var(--color-danger)";

  const stats = [
    { icon: "check", tone: "success", value: `${successRate}%`, label: "Success rate" },
    { icon: "download", tone: "info", value: avgFetched.toLocaleString(), label: "Avg fetched" },
    { icon: "x", tone: "danger", value: totalFailed.toLocaleString(), label: "Failed runs" },
    { icon: "trending", tone: "neutral", value: totalRuns, label: "Total runs" },
  ];

  return (
    <div className="sync-trend">
      <div className="sync-trend__header">
        <div className="sync-trend__title-group">
          <span className="sync-trend__badge"><Icon name="trending" size={16} /></span>
          <div>
            <h3>Sync volume trend</h3>
            <p>Overview of sync performance over time</p>
          </div>
        </div>
        <div className="sync-trend__controls">
          <div className="sync-trend__runs-picker">
            <button
              type="button"
              className="sync-trend__dropdown"
              onClick={() => setRunsOpen((o) => !o)}
              aria-expanded={runsOpen}
            >
              Last {Math.min(runsLimit, logs.length)} runs <Icon name="chevronDown" size={14} />
            </button>
            {runsOpen && (
              <>
                <div className="sync-trend__runs-scrim" onClick={() => setRunsOpen(false)} />
                <ul className="sync-trend__runs-menu" role="listbox">
                  {SYNC_RUN_OPTIONS.map((n) => (
                    <li key={n}>
                      <button
                        type="button"
                        className={`sync-trend__runs-option${n === runsLimit ? " sync-trend__runs-option--active" : ""}`}
                        onClick={() => { setRunsLimit(n); setRunsOpen(false); }}
                      >
                        Last {n} runs
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </div>
      </div>

      <div className="sync-trend__stats">
        {stats.map((s) => (
          <div className="sync-trend__stat" key={s.label}>
            <span className={`sync-trend__stat-icon sync-trend__stat-icon--${s.tone}`}>
              <Icon name={s.icon} size={14} />
            </span>
            <div>
              <span className="sync-trend__stat-value">{s.value}</span>
              <span className="sync-trend__stat-label">{s.label}</span>
            </div>
          </div>
        ))}
      </div>

      <div className="sync-trend__chart">
        <div className="sync-trend__yaxis">
          {Array.from({ length: gridSteps + 1 }).map((_, i) => (
            <span key={i}>{Math.round(axisMax - (axisMax / gridSteps) * i)}</span>
          ))}
        </div>

        <div className="sync-trend__plot">
          <svg viewBox={`0 0 ${width} ${height}`} width="100%" height={height} preserveAspectRatio="none">
            <defs>
              <linearGradient id="syncTrendFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--color-danger, #DC2626)" stopOpacity="0.22" />
                <stop offset="100%" stopColor="var(--color-danger, #DC2626)" stopOpacity="0" />
              </linearGradient>
              <marker id="syncTrendArrow" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M0 0L10 5L0 10Z" fill="var(--color-danger, #DC2626)" />
              </marker>
            </defs>

            {Array.from({ length: gridSteps + 1 }).map((_, i) => {
              const y = padTop + (i / gridSteps) * (height - padTop - padBottom);
              return (
                <line
                  key={i}
                  x1={padX}
                  x2={width - padX}
                  y1={y}
                  y2={y}
                  stroke="var(--color-border, #E5E7EB)"
                  strokeWidth="1"
                  strokeDasharray={i === 0 ? "4 4" : undefined}
                />
              );
            })}

            <path d={areaPath} fill="url(#syncTrendFill)" stroke="none" />
            <path
              d={linePath}
              fill="none"
              stroke="var(--color-danger, #DC2626)"
              strokeWidth="2.5"
              strokeLinecap="butt"
              strokeLinejoin="miter"
              markerEnd="url(#syncTrendArrow)"
            />

            {coords.map((c, i) => (
              <circle
                key={i}
                cx={c.x}
                cy={c.y}
                r={hoverIdx === i ? 5 : 3}
                style={{ fill: statusColor(c.status) }}
                stroke="var(--color-surface, #fff)"
                strokeWidth="2"
                className="sparkline__dot"
                onMouseEnter={() => setHoverIdx(i)}
                onMouseLeave={() => setHoverIdx(null)}
              />
            ))}
          </svg>

          {hoverIdx !== null && (
            <div className="sparkline__tooltip" style={{ left: `${(coords[hoverIdx].x / width) * 100}%` }}>
              <strong>{coords[hoverIdx].fetched.toLocaleString()}</strong> fetched
              <span>{coords[hoverIdx].inserted} inserted · {coords[hoverIdx].updated} updated · {coords[hoverIdx].failed} failed</span>
              <span className="mono">{coords[hoverIdx].type} · {coords[hoverIdx].trigger}</span>
            </div>
          )}

          <div className="sync-trend__xaxis">
            <span>{coords[0].label}</span>
            <span>{coords[coords.length - 1].label}</span>
          </div>
        </div>
      </div>

      <div className="sync-trend__footer">
        <div className="sync-trend__legend">
          <span><span className="sync-trend__legend-swatch sync-trend__legend-swatch--line" /> Sync volume</span>
          <span><span className="sync-trend__legend-swatch sync-trend__legend-swatch--dashed" /> Success threshold (100%)</span>
        </div>
      </div>
    </div>
  );
}

export {
  zigzagPath,
  niceCeiling,
  SYNC_RUN_OPTIONS,
  SyncTrendChart,
};
