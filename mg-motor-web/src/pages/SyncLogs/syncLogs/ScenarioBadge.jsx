import PathBadge from "../../../ui/PathBadge/PathBadge";
import { shortText } from "./scenarios";

/**
 * ScenarioBadge.jsx
 * -----------------------------------------------------------------------
 * Scenario badge, and the table cell that lists a run's scenarios.
 */

function ScenarioBadge({ scenario, showCount = true }) {
  const { path, number, label } = scenario.info;
  return (
    <PathBadge
      path={path}
      number={number}
      count={showCount ? scenario.count : undefined}
      guessed={scenario.guessed}
      title={scenario.guessed ? `${label} (estimated from log data)` : label}
    />
  );
}

// Table-cell version: shows outcome badges for the row. When a path
// filter is active (Happy/Unhappy tab), only badges matching that
// path are shown — a mixed row on the Happy tab shows just its
// happy badges, not the unhappy ones alongside them.
function ScenarioCell({ scenarios, filterPath = "all" }) {
  const visible = filterPath === "all" ? scenarios : scenarios.filter((s) => s.info.path === filterPath);
  const highlighted = visible.find((s) => s.info.path === "unhappy") || visible[0];
  return (
    <div className="sync-logs__scenario-cell">
      <div className="sync-logs__scenario-badges">
        {visible.map((s) => (
          <ScenarioBadge key={s.code} scenario={s} />
        ))}
      </div>
      {highlighted && (
        <span
          className="sync-logs__scenario-message"
          style={{
            backgroundColor: highlighted.info.color.bg,
            color: highlighted.info.color.text,
            borderLeftColor: highlighted.info.color.text,
          }}
          title={highlighted.info.description}
        >
          {shortText(highlighted.info.description)}
        </span>
      )}
    </div>
  );
}

export {
  ScenarioBadge,
  ScenarioCell,
};
