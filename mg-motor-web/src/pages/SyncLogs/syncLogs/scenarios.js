import { SCENARIO_CATALOG, catalogSortKey } from "./constants";

/**
 * scenarios.js
 * -----------------------------------------------------------------------
 * Works out which Happy / Unhappy scenarios a sync run hit: from the stored
 * scenario summary when there is one, otherwise from the run's counts and error text.
 */

const normalizeScenarioCode = (raw) => {
  if (!raw) return null;
  return String(raw)
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9-]/g, "");
};

// ---------------------------------------------------------
// A "failed" record isn't always a real failure. If a record's
// own error text says it was skipped because it matched an
// existing lead on Enq. ID / email / mobile, that's Happy-3
// (Duplicate detected) per the client's own scenario table — not
// an integration error.
// ---------------------------------------------------------
const DUPLICATE_KEYWORDS = [
  "duplicate",
  "already exists",
  "already exist",
  "existing lead",
  "existing record",
  "existing enquiry",
  "matched existing",
  "same email",
  "same mobile",
  "same phone",
  "email/mobile match",
  "email or mobile",
  "idempotent replay",
];

const UNHAPPY_KEYWORD_RULES = [
  { code: "unhappy-3", keywords: ["dealer unavailable", "inactive dealer", "dealer inactive"] },
  { code: "unhappy-4", keywords: ["write to oem", "oem update failed", "oem write failed"] },
  { code: "unhappy-5", keywords: ["postcode", "dealer mapping", "ambiguous dealer", "no dealer"] },
  { code: "unhappy-6", keywords: ["conflict", "concurrent"] },
  { code: "unhappy-7", keywords: ["out of order", "out-of-order", "sequence"] },
  { code: "unhappy-8", keywords: ["consent", "privacy", "opt-in", "opt in"] },
  { code: "unhappy-9", keywords: ["reject", "spam"] },
  { code: "unhappy-10", keywords: ["sla", "24 hour", "24h", "no action"] },
  { code: "unhappy-11", keywords: ["partial transaction", "mismatch"] },
  { code: "unhappy-12", keywords: ["migration", "offboard"] },
  {
    code: "unhappy-2",
    keywords: [
      "missing",
      "mandatory",
      "required field",
      "invalid",
      "dealer_code",
      "dealer code",
    ],
  },
  { code: "unhappy-1", keywords: ["timeout", "connection", "econnrefused", "5xx", "unavailable"] },
];

// Classifies ONE record-level error string into a scenario code.
// Duplicate signals win first (they're Happy-3, not a failure);
// otherwise the first matching keyword rule wins; otherwise it
// falls back to the generic integration-failure bucket.
const classifyErrorText = (text) => {
  const lower = (text || "").toLowerCase();
  if (DUPLICATE_KEYWORDS.some((kw) => lower.includes(kw))) return "happy-3";
  for (const { code, keywords } of UNHAPPY_KEYWORD_RULES) {
    if (keywords.some((kw) => lower.includes(kw))) return code;
  }
  return "unhappy-1";
};

// The backend field has been seen as both error_details (current,
// an array of {crm_record_id, error}) and error_message (legacy,
// a single string or JSON blob). Read whichever is present and
// normalize to a flat list of {recordId, text}.
const parseErrorEntries = (log) => {
  const raw = log?.error_details ?? log?.error_message;
  if (!raw) return [];
  let parsed;
  try {
    parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    return [{ recordId: null, text: String(raw) }];
  }
  const arr = Array.isArray(parsed) ? parsed : [parsed];
  return arr.map((item) => {
    if (item && typeof item === "object") {
      return {
        recordId: item.crm_record_id || item.id || item.recordId || null,
        text: item.error || item.message || JSON.stringify(item),
      };
    }
    return { recordId: null, text: String(item) };
  });
};

// ---------------------------------------------------------
// Resolves a sync-log ROW into every distinct outcome it actually
// contains, each with a record count — e.g. "27 fetched" can mean
// 1 × Happy 1 (new lead), 2 × Unhappy 2 (invalid data), and
// 1 × Happy 3 (an actual exact 15-minute duplicate) all in one run.
// This replaces the old one-badge-per-row model, which forced a
// mixed run into a single misleading bucket.
// ---------------------------------------------------------
const parseStoredScenarioSummary = (log) => {
  const raw = (log?.happy_unhappy_path_name || "").trim();
  if (!raw) return null;

  const segments = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (segments.length === 0) return null;

  const results = [];
  segments.forEach((segment) => {
    const match = /^(Happy|Unhappy)\s+(\d+)\s+x(\d+)$/i.exec(segment);
    if (!match) return;
    const code = `${match[1].toLowerCase()}-${match[2]}`;
    const info = SCENARIO_CATALOG[code];
    if (!info) return;
    results.push({
      code,
      info,
      count: Number(match[3]) || 1,
      recordIds: [],
      guessed: false,
    });
  });

  return results.length > 0
    ? results.sort((a, b) => catalogSortKey(a.code) - catalogSortKey(b.code))
    : null;
};

const resolveRowScenarios = (log) => {
  const stored = parseStoredScenarioSummary(log);
  if (stored) return stored;
  return resolveRowScenariosLegacy(log);
};

const resolveRowScenariosLegacy = (log) => {
  const explicitCode = normalizeScenarioCode(
    log?.scenario_code || log?.scenario || log?.path_code || log?.scenarioCode
  );
  if (explicitCode && SCENARIO_CATALOG[explicitCode]) {
    const total = Number(log.total_records_fetched) || 1;
    return [
      {
        code: explicitCode,
        info: SCENARIO_CATALOG[explicitCode],
        count: total,
        recordIds: [],
        guessed: false,
      },
    ];
  }

  if (log.sync_type === "Dealer_Sync") return [];

  const inserted = Number(log.records_inserted) || 0;
  const updated = Number(log.records_updated) || 0;
  const failed = Number(log.records_failed) || 0;
  const fetched = Number(log.total_records_fetched) || 0;

  const buckets = new Map();
  const addToBucket = (code, count, recordId) => {
    if (!SCENARIO_CATALOG[code] || count <= 0) return;
    const existing = buckets.get(code) || { count: 0, recordIds: [] };
    existing.count += count;
    if (recordId) existing.recordIds.push(recordId);
    buckets.set(code, existing);
  };

  const errorEntries = parseErrorEntries(log);
  errorEntries.forEach((entry) => addToBucket(classifyErrorText(entry.text), 1, entry.recordId));

  const unexplainedFailed = failed - errorEntries.length;
  if (unexplainedFailed > 0) addToBucket("unhappy-1", unexplainedFailed);

  if (inserted > 0) {
    const trigger = (log.sync_trigger || "").toLowerCase();
    addToBucket(trigger.includes("schedul") || trigger.includes("retry") ? "happy-4" : "happy-1", inserted);
  }

  if (updated > 0) {
    addToBucket(log.sync_type === "Dealer_Sync" ? "happy-5" : "happy-2", updated);
  }

  if (buckets.size === 0) {
    if (log.status !== "Success") addToBucket("unhappy-1", fetched || 1);
  }

  return Array.from(buckets.entries())
    .map(([code, { count, recordIds }]) => ({
      code,
      info: SCENARIO_CATALOG[code],
      count,
      recordIds,
      guessed: true,
    }))
    .sort((a, b) => catalogSortKey(a.code) - catalogSortKey(b.code));
};

const shortText = (text, max = 78) =>
  !text ? "" : text.length > max ? `${text.slice(0, max - 1)}…` : text;

export {
  normalizeScenarioCode,
  DUPLICATE_KEYWORDS,
  UNHAPPY_KEYWORD_RULES,
  classifyErrorText,
  parseErrorEntries,
  parseStoredScenarioSummary,
  resolveRowScenarios,
  resolveRowScenariosLegacy,
  shortText,
};
