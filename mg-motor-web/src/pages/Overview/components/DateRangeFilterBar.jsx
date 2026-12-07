import DatePicker from "../../../ui/DatePicker/DatePicker";
import Dropdown from "../../../ui/Dropdown/Dropdown";

/**
 * DateRangeFilterBar.jsx
 * -----------------------------------------------------------------------
 * Date range + dealer filter bar with presets (today, 7 days, ...).
 */

function formatDateInput(date) {
  return date.toISOString().slice(0, 10);
}

/** Computes {from, to} (YYYY-MM-DD) for a preset key; null for 'custom'. */
function computePresetRange(key) {
  const now = new Date();
  const todayStr = formatDateInput(now);

  switch (key) {
    case "today":
      return { from: todayStr, to: todayStr };
    case "yesterday": {
      const y = new Date(now);
      y.setDate(y.getDate() - 1);
      const s = formatDateInput(y);
      return { from: s, to: s };
    }
    case "last7": {
      const start = new Date(now);
      start.setDate(start.getDate() - 6);
      return { from: formatDateInput(start), to: todayStr };
    }
    case "last30": {
      const start = new Date(now);
      start.setDate(start.getDate() - 29);
      return { from: formatDateInput(start), to: todayStr };
    }
    case "thisMonth": {
      const start = new Date(now.getFullYear(), now.getMonth(), 1);
      return { from: formatDateInput(start), to: todayStr };
    }
    default:
      return null; // 'custom' — caller keeps whatever the user typed
  }
}

const DATE_PRESETS = [
  { key: "today", label: "Today" },
  { key: "yesterday", label: "Yesterday" },
  { key: "last7", label: "Last 7 Days" },
  { key: "last30", label: "Last 30 Days" },
  { key: "thisMonth", label: "This Month" },
  { key: "custom", label: "Custom Range" },
];

/** Date range + dealer filter bar. Pure controlled UI — no data logic. */
function DateRangeFilterBar({ fromDate, toDate, dealerCode, dealers, preset, onChange, onApply, onReset }) {
  return (
    <div className="health-filterbar">
      <div className="health-filterbar__presets">
        {DATE_PRESETS.map((p) => (
          <button
            key={p.key}
            type="button"
            className={`health-filterbar__preset${preset === p.key ? " health-filterbar__preset--active" : ""}`}
            onClick={() => onChange({ preset: p.key })}
          >
            {p.label}
          </button>
        ))}
      </div>
      <div className="health-filterbar__row">
        <div className="health-filterbar__field">
          <span>From</span>
          <DatePicker
            value={fromDate || ""}
            max={toDate || undefined}
            onChange={(value) => onChange({ preset: "custom", fromDate: value })}
          />
        </div>
        <div className="health-filterbar__field">
          <span>To</span>
          <DatePicker
            value={toDate || ""}
            min={fromDate || undefined}
            onChange={(value) => onChange({ preset: "custom", toDate: value })}
          />
        </div>
        <div className="health-filterbar__field">
          <span>Dealer</span>
          <Dropdown
            ariaLabel="Dealer"
            value={dealerCode}
            onChange={(value) => onChange({ dealerCode: value })}
            options={[
              { value: "", label: "All Dealers" },
              ...dealers.map((d) => ({ value: d.dealer_code, label: `${d.dealer_code} — ${d.dealer_name}` })),
            ]}
          />
        </div>
        <div className="health-filterbar__actions">
          <button type="button" className="health-filterbar__apply" onClick={onApply}>Apply Filters</button>
          <button type="button" className="health-filterbar__reset" onClick={onReset}>Reset</button>
        </div>
      </div>
    </div>
  );
}

export {
  formatDateInput,
  computePresetRange,
  DATE_PRESETS,
  DateRangeFilterBar,
};
