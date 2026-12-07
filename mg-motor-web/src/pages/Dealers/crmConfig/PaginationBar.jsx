import Pagination from "../../../ui/Pagination/Pagination";
import { PAGE_SIZE_OPTIONS } from "./constants";

/**
 * PaginationBar.jsx
 * -----------------------------------------------------------------------
 * The page's pagination control.
 */

function PaginationBar({ page, pageSize, total, onPageChange, onPageSizeChange, compact = false }) {
  return (
    <Pagination
      compact={compact}
      page={page}
      pageCount={Math.max(1, Math.ceil(total / pageSize))}
      total={total}
      noun="result"
      onPageChange={onPageChange}
      pageSize={pageSize}
      pageSizeOptions={PAGE_SIZE_OPTIONS}
      onPageSizeChange={onPageSizeChange}
    />
  );
}

export {
  PaginationBar,
};
