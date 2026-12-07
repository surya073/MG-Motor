import { EmptyPlaceholder } from "./overviewUi";

/**
 * PipelineBars.jsx
 * -----------------------------------------------------------------------
 * Lead pipeline bars: the funnel bar and the stage bar (terminal stages last).
 */

/**
 * Horizontal pipeline / funnel bar — same status data as the donut,
 * shown as a single proportional bar. (unchanged logic)
 */
function PipelineFunnelBar({ segments, total }) {
  return (
    <div className="funnel-bar">
      <div className="funnel-bar__track">
        {segments.map((s) => {
          const pct = total > 0 ? (s.value / total) * 100 : 0;
          if (pct <= 0) return null;
          return (
            <div
              key={s.key}
              className="funnel-bar__segment"
              style={{ width: `${pct}%`, backgroundColor: s.color }}
              title={`${s.label}: ${s.value} (${Math.round(pct)}%)`}
            />
          );
        })}
      </div>
    </div>
  );
}

// Terminal/negative outcomes excluded from the forward-moving pipeline
// view below — a lead that's Lost, Not Qualified, Junk, or stuck needing
// attention isn't "in progress", so it would misrepresent this card's
// "share of active leads" framing rather than genuinely being a stage.
const PIPELINE_TERMINAL_KEYS = new Set(["not_qualified", "lost", "junk", "needs_attention", "other"]);

/**
 * PipelineStageBar — a stepped, labelled progress meter across the
 * real, currently-open lead-handling stages (Not Contacted → In
 * Progress), each stage sized by its share of the active pipeline.
 * Sits where a generic "quick actions" grid used to be — this card
 * actually says something.
 */
function PipelineStageBar({ segments, total }) {
  const stages = segments.filter((s) => !PIPELINE_TERMINAL_KEYS.has(s.key));
  if (stages.length === 0) {
    return (
      <EmptyPlaceholder
        compact
        icon="trending"
        title="No leads currently in progress"
        hint="Open pipeline stages will show up here as leads are worked."
      />
    );
  }
  return (
    <div className="stage-bar">
      {stages.map((s) => {
        const pct = total > 0 ? Math.round((s.value / total) * 100) : 0;
        return (
          <div className="stage-bar__stage" key={s.key}>
            <div className="stage-bar__head">
              <span className="stage-bar__dot" style={{ backgroundColor: s.color }} />
              <span className="stage-bar__label">{s.label}</span>
              <span className="stage-bar__pct">{pct}%</span>
            </div>
            <div className="stage-bar__track">
              <div
                className="stage-bar__fill"
                style={{ width: `${pct}%`, backgroundColor: s.color }}
              />
            </div>
            <span className="stage-bar__count">{s.value.toLocaleString()} leads</span>
          </div>
        );
      })}
    </div>
  );
}

export {
  PipelineFunnelBar,
  PIPELINE_TERMINAL_KEYS,
  PipelineStageBar,
};
