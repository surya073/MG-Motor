/**
 * SyncLogsPage
 * -----------------------------------------------------------------------
 * Dealer / lead sync run history with Happy / Unhappy scenario filters.
 * State and behaviour live in useSyncLogs(); the toolbar, table columns
 * and detail panel are in ./syncLogs/.
 */
import Table from "../../ui/Table/Table";
import Pagination from "../../ui/Pagination/Pagination";
import { Alert } from "../../ui/Alerts/Alerts";
import {
  PAGE_SIZE_OPTIONS,
} from "./syncLogs/constants";
import { useSyncLogs } from "./syncLogs/useSyncLogs";
import { SyncDetailOffcanvas } from "./syncLogs/SyncDetailOffcanvas";
import { SyncLogsToolbar } from "./syncLogs/SyncLogsToolbar";
import "./SyncLogsPage.css";
import "../../ui/Skeleton/Skeleton.css";

export default function SyncLogsPage() {
  const crm = useSyncLogs();
  const {
    columns,
    currentPage,
    filtered,
    handlePageSizeChange,
    loadError,
    loading,
    pageCount,
    pageRows,
    pageSize,
    selectedLog,
    setLoadError,
    setPageIndex,
    setSelectedLog,
  } = crm;
  return (
    <div className="sync-logs">
      {loadError && (
        <Alert variant="error" onClose={() => setLoadError(null)}>
          {loadError}
        </Alert>
      )}

      <SyncLogsToolbar crm={crm} />

      <Table
        columns={columns}
        rows={pageRows}
        loading={loading}
        emptyMessage="No sync runs yet"
        onRowClick={(row) => setSelectedLog(row)}
      />

      <Pagination
        page={currentPage + 1}
        pageCount={pageCount}
        total={filtered.length}
        noun="run"
        onPageChange={(p) => setPageIndex(p - 1)}
        pageSize={pageSize}
        pageSizeOptions={PAGE_SIZE_OPTIONS}
        onPageSizeChange={handlePageSizeChange}
      />

      {selectedLog && <SyncDetailOffcanvas crm={crm} />}
    </div>
  );
}
