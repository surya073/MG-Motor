import Table from "../../../ui/Table/Table";
import { PaginationBar } from "./PaginationBar";

/**
 * LogsTab.jsx
 * -----------------------------------------------------------------------
 * The Logs tab: the selected dealer's recent integration log rows with their
 * scenario, and a retry action on failed outbound syncs.
 */

export function LogsTab({ crm }) {
  const {
    logColumns,
    logs,
    logsLoading,
    logsPage,
    logsPageSize,
    paginatedLogs,
    setActiveLogDetail,
    setLogsPage,
    setLogsPageSize,
  } = crm;
  return (
    <>
      <Table
        columns={logColumns}
        rows={paginatedLogs}
        loading={logsLoading}
        emptyMessage="No integration activity yet"
        onRowClick={(row) => setActiveLogDetail(row)}
        showSerial={false}
      />
      {!logsLoading && logs.length > 0 && (
        <PaginationBar
          page={logsPage}
          pageSize={logsPageSize}
          total={logs.length}
          onPageChange={setLogsPage}
          onPageSizeChange={(size) => {
            setLogsPageSize(size);
            setLogsPage(1);
          }}
        />
      )}
    </>
  );
}
