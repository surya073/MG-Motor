import { CONNECTED_STATUSES } from "./constants";

/**
 * utils.js
 * -----------------------------------------------------------------------
 * Small pure helpers for the Dealer CRM configuration page.
 */

// push_enabled comes back from the Data Store as a boolean or a "true"/"false"
// string; a dealer that was never switched off has no value and is on.
function isPushOn(value) {
  return !(value === false || value === 0 || String(value).toLowerCase() === "false" || String(value) === "0");
}

function formatQueuedDate(value) {
  if (!value) return "";
  const parsed = new Date(`${String(value).replace(" ", "T").slice(0, 19)}Z`);
  return Number.isNaN(parsed.getTime())
    ? ""
    : parsed.toLocaleString("en-AU", { dateStyle: "medium", timeStyle: "short", timeZone: "Australia/Sydney" });
}

/* ---------- Connection summary (read-only view) ---------- */

function isDealerConnected(dealer) {
  const rawStatus = dealer.integration_status || dealer.crm_status || dealer.status;
  return CONNECTED_STATUSES.includes(rawStatus);
}

function paginate(rows, page, pageSize) {
  const start = (page - 1) * pageSize;
  return rows.slice(start, start + pageSize);
}

/**
 * Chevron step bar colours: the active step is green, a step that is
 * already complete is blue, and everything else stays grey.
 */
function tabStepClass(key, activeTab, completed) {
  if (key === activeTab) return "dealer-crm-config__tab--active";
  return completed[key] ? "dealer-crm-config__tab--info" : "";
}

export {
  isPushOn,
  formatQueuedDate,
  isDealerConnected,
  paginate,
  tabStepClass,
};
