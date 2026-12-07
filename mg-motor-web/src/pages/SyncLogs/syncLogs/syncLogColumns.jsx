import Badge from "../../../ui/Badge/Badge";
import { STATUS_TONES, SYNC_TYPE_LABELS, SYNC_TYPE_TONES } from "./constants";
import { ScenarioCell } from "./ScenarioBadge";
import { resolveRowScenarios } from "./scenarios";

/**
 * syncLogColumns.jsx
 * -----------------------------------------------------------------------
 * Column definitions for the sync runs table.
 */

// Table columns; Inserted/Updated/Failed show a dash when the outcome tab hides them.
function buildSyncLogColumns(pathFilter) {
  return [
    {
      key: "scenario",
      label: "Scenario",
      render: (row) => <ScenarioCell scenarios={resolveRowScenarios(row)} filterPath={pathFilter} />,
    },
    {
      key: "sync_type",
      label: "Type",
      render: (row) => (
        <Badge tone={SYNC_TYPE_TONES[row.sync_type] || "neutral"}>
          {SYNC_TYPE_LABELS[row.sync_type] || row.sync_type}
        </Badge>
      ),
    },
    { key: "sync_trigger", label: "Trigger" },
    { key: "total_records_fetched", label: "Fetched" },
    {
      key: "records_inserted",
      label: "Inserted",
      render: (row) =>
        pathFilter === "unhappy" ? (
          <span className="sync-logs__cell-muted">—</span>
        ) : row.records_inserted ? (
          <Badge tone="success">{row.records_inserted}</Badge>
        ) : (
          row.records_inserted
        ),
    },
    {
      key: "records_updated",
      label: "Updated",
      render: (row) =>
        pathFilter === "unhappy" ? (
          <span className="sync-logs__cell-muted">—</span>
        ) : row.records_updated ? (
          <Badge tone="info">{row.records_updated}</Badge>
        ) : (
          row.records_updated
        ),
    },
    {
      key: "records_failed",
      label: "Failed",
      render: (row) =>
        pathFilter === "happy" ? (
          <span className="sync-logs__cell-muted">—</span>
        ) : row.records_failed ? (
          <Badge tone="danger">{row.records_failed}</Badge>
        ) : (
          <Badge tone="neutral">0</Badge>
        ),
    },
    {
      key: "status",
      label: "Status",
      render: (row) => <Badge tone={STATUS_TONES[row.status] || "neutral"}>{row.status}</Badge>,
    },
    {
      key: "triggered_by",
      label: "Triggered by",
      render: (row) => <Badge tone="neutral">{row.triggered_by || "System"}</Badge>,
    },
    { key: "start_time", label: "Started" },
    { key: "end_time", label: "Finished" },
  ];
}

export {
  buildSyncLogColumns,
};
