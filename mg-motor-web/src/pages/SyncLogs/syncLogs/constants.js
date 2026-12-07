/**
 * constants.js
 * -----------------------------------------------------------------------
 * Sync log constants: filter options, badge tones and the Happy / Unhappy
 * scenario catalog (labels, colours, descriptions) the page classifies runs into.
 */

const PAGE_SIZE_OPTIONS = [5, 10, 20, 50];

const SYNC_TYPE_OPTIONS = [
  { value: "", label: "All sync types" },
  { value: "Dealer_Sync", label: "Dealer Sync" },
  { value: "Lead_Sync", label: "Lead Sync" },
];

const STATUS_TONES = {
  Success: "success",
  Partial: "warning",
  Failed: "danger",
};

const SYNC_TYPE_TONES = {
  Dealer_Sync: "info",
  Lead_Sync: "neutral",
};

const SYNC_TYPE_LABELS = {
  Dealer_Sync: "Dealer Sync",
  Lead_Sync: "Lead Sync",
};

// =========================================================
// SCENARIO CATALOG — the client's full Happy/Unhappy path matrix.
// =========================================================
const SCENARIO_CATALOG = {
  "happy-1": {
    path: "happy",
    number: 1,
    label: "New enquiry routed successfully",
    source: "OEM CRM",
    description: "New enquiry created in OEM CRM with status = 'Update Pending'. Fires via OEM webhook (or scheduled poll of records where Status = Update Pending). Mandatory fields present.",
    color: { bg: "var(--scenario-happy-1-bg)", text: "var(--scenario-happy-1-text)" },
  },
  "happy-2": {
    path: "happy",
    number: 2,
    label: "Dealer progresses enquiry (status sync)",
    source: "Dealer CRM",
    description: "Dealer CRM sends a receipt on accept, then subsequent status changes. Fires on dealer webhook per change, plus a daily scheduled reconcile pull.",
    color: { bg: "var(--scenario-happy-2-bg)", text: "var(--scenario-happy-2-text)" },
  },
  "happy-3": {
    path: "happy",
    number: 3,
    label: "Duplicate detected",
    source: "Middleware",
    description: "During ingest of a new enquiry, every mandatory duplicate-key field matches for the same dealer inside the configurable 15-minute window. Inquiry-ID replay protection is separate.",
    color: { bg: "var(--scenario-happy-3-bg)", text: "var(--scenario-happy-3-text)" },
  },
  "happy-4": {
    path: "happy",
    number: 4,
    label: "Integration recovery (replay)",
    source: "Scheduler",
    description: "Connectivity is restored after an outage and queued messages exist. The retry/replay processor runs.",
    color: { bg: "var(--scenario-happy-4-bg)", text: "var(--scenario-happy-4-text)" },
  },
  "happy-5": {
    path: "happy",
    number: 5,
    label: "Data synchronisation (dealer → OEM)",
    source: "Dealer CRM",
    description: "Dealer updates customer/enquiry fields. Fires on dealer change event, plus daily scheduled pull.",
    color: { bg: "var(--scenario-happy-5-bg)", text: "var(--scenario-happy-5-text)" },
  },
  "unhappy-1": {
    path: "unhappy",
    number: 1,
    label: "API / integration failure",
    source: "Middleware",
    description: "During push to the dealer: adapter returns timeout, 5xx, or connection error (a recoverable failure).",
    color: { bg: "var(--scenario-unhappy-1-bg)", text: "var(--scenario-unhappy-1-text)" },
  },
  "unhappy-2": {
    path: "unhappy",
    number: 2,
    label: "Invalid / missing data",
    source: "Middleware",
    description: "During validation on ingest from OEM: a mandatory field is missing or a value fails format/business rules. NON-recoverable — no retry.",
    color: { bg: "var(--scenario-unhappy-2-bg)", text: "var(--scenario-unhappy-2-text)" },
  },
  "unhappy-3": {
    path: "unhappy",
    number: 3,
    label: "Dealer unavailable (after 24h retry)",
    source: "Scheduler",
    description: "Mapped dealer is inactive/unavailable and the retry window (24h) is exhausted.",
    color: { bg: "var(--scenario-unhappy-3-bg)", text: "var(--scenario-unhappy-3-text)" },
  },
  "unhappy-4": {
    path: "unhappy",
    number: 4,
    label: "Status update failure (dealer → OEM)",
    source: "Middleware",
    description: "A dealer update is received but the write to OEM fails (recoverable).",
    color: { bg: "var(--scenario-unhappy-4-bg)", text: "var(--scenario-unhappy-4-text)" },
  },
  "unhappy-5": {
    path: "unhappy",
    number: 5,
    label: "Wrong / rejected dealer mapping",
    source: "Middleware",
    description: "During routing: postcode resolves to no dealer, an ambiguous dealer, or an invalid postcode-to-dealer configuration.",
    color: { bg: "var(--scenario-unhappy-5-bg)", text: "var(--scenario-unhappy-5-text)" },
  },
  "unhappy-6": {
    path: "unhappy",
    number: 6,
    label: "Ownership conflict",
    source: "Middleware",
    description: "OEM and dealer independently update the same enquiry/field (concurrent edits).",
    color: { bg: "var(--scenario-unhappy-6-bg)", text: "var(--scenario-unhappy-6-text)" },
  },
  "unhappy-7": {
    path: "unhappy",
    number: 7,
    label: "Out-of-order events",
    source: "Middleware",
    description: "A status update arrives before the enquiry-created record exists.",
    color: { bg: "var(--scenario-unhappy-7-bg)", text: "var(--scenario-unhappy-7-text)" },
  },
  "unhappy-8": {
    path: "unhappy",
    number: 8,
    label: "Consent / privacy mismatch",
    source: "Middleware",
    description: "Consent/privacy data is incomplete or incorrect (e.g. Privacy Opt-In missing/mismatched) at OEM→dealer send or on dealer receipt.",
    color: { bg: "var(--scenario-unhappy-8-bg)", text: "var(--scenario-unhappy-8-text)" },
  },
  "unhappy-9": {
    path: "unhappy",
    number: 9,
    label: "Dealer rejects enquiry",
    source: "Dealer CRM",
    description: "Dealer marks the enquiry as rejected (spam/invalid). A rejection event is received.",
    color: { bg: "var(--scenario-unhappy-9-bg)", text: "var(--scenario-unhappy-9-text)" },
  },
  "unhappy-10": {
    path: "unhappy",
    number: 10,
    label: "SLA breach",
    source: "Scheduler",
    description: "Dealer received the enquiry but takes no action within 24 hours. The SLA monitor fires.",
    color: { bg: "var(--scenario-unhappy-10-bg)", text: "var(--scenario-unhappy-10-text)" },
  },
  "unhappy-11": {
    path: "unhappy",
    number: 11,
    label: "Partial transaction",
    source: "Middleware",
    description: "OEM records the enquiry successfully but the dealer creation fails, leaving a mismatch.",
    color: { bg: "var(--scenario-unhappy-11-bg)", text: "var(--scenario-unhappy-11-text)" },
  },
  "unhappy-12": {
    path: "unhappy",
    number: 12,
    label: "Dealer CRM migration / offboarding",
    source: "Scheduler",
    description: "Dealer changes CRM or leaves the network. Eligible enquiries = status NOT IN (Not Qualified, Lost, Dropped) AND age_in_days < 14.",
    color: { bg: "var(--scenario-unhappy-12-bg)", text: "var(--scenario-unhappy-12-text)" },
  },
};

// Sort key so bucket lists always render in a stable, sensible order:
// all Happy scenarios (by number) before all Unhappy ones (by number).
const catalogSortKey = (code) => {
  const info = SCENARIO_CATALOG[code];
  return (info.path === "happy" ? 0 : 1000) + info.number;
};

const SCENARIO_LIST = Object.entries(SCENARIO_CATALOG).map(([code, info]) => ({ code, ...info }));

const PATH_FILTER_OPTIONS = [
  { value: "all", label: "All runs" },
  { value: "happy", label: "Happy" },
  { value: "unhappy", label: "Unhappy" },
];

const DETAIL_TABS = [
  { key: "overview", label: "Overview" },
  { key: "records", label: "Records" },
  { key: "errors", label: "Error Details" },
];

export {
  PAGE_SIZE_OPTIONS,
  SYNC_TYPE_OPTIONS,
  STATUS_TONES,
  SYNC_TYPE_TONES,
  SYNC_TYPE_LABELS,
  SCENARIO_CATALOG,
  catalogSortKey,
  SCENARIO_LIST,
  PATH_FILTER_OPTIONS,
  DETAIL_TABS,
};
