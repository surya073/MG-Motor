import Badge from "../../../ui/Badge/Badge";

/**
 * dealerLogs.jsx
 * -----------------------------------------------------------------------
 * Classifies a dealer's integration log row into its Happy / Unhappy scenario
 * for the Logs tab (stored scenario first, then the legacy derivation), and the
 * status badge shown beside it.
 */

const DEALER_LOG_SCENARIOS = {
  "happy-1": {
    path: "happy",
    number: 1,
    label: "New enquiry routed successfully",
    color: { bg: "var(--scenario-happy-1-bg)", text: "var(--scenario-happy-1-text)" },
  },
  "happy-2": {
    path: "happy",
    number: 2,
    label: "Dealer progresses enquiry (status sync)",
    color: { bg: "var(--scenario-happy-2-bg)", text: "var(--scenario-happy-2-text)" },
  },
  "happy-3": {
    path: "happy",
    number: 3,
    label: "Duplicate detected",
    color: { bg: "var(--scenario-happy-3-bg)", text: "var(--scenario-happy-3-text)" },
  },
  "happy-4": {
    path: "happy",
    number: 4,
    label: "Integration recovery (replay)",
    color: { bg: "var(--scenario-happy-4-bg)", text: "var(--scenario-happy-4-text)" },
  },
  "happy-5": {
    path: "happy",
    number: 5,
    label: "Data synchronisation (dealer → OEM)",
    color: { bg: "var(--scenario-happy-5-bg)", text: "var(--scenario-happy-5-text)" },
  },
  "unhappy-1": {
    path: "unhappy",
    number: 1,
    label: "API / integration failure",
    color: { bg: "var(--scenario-unhappy-1-bg)", text: "var(--scenario-unhappy-1-text)" },
  },
  "unhappy-2": {
    path: "unhappy",
    number: 2,
    label: "Invalid / missing data",
    color: { bg: "var(--scenario-unhappy-2-bg)", text: "var(--scenario-unhappy-2-text)" },
  },
  "unhappy-3": {
    path: "unhappy",
    number: 3,
    label: "Dealer unavailable (after 24h retry)",
    color: { bg: "var(--scenario-unhappy-3-bg)", text: "var(--scenario-unhappy-3-text)" },
  },
  "unhappy-4": {
    path: "unhappy",
    number: 4,
    label: "Status update failure (dealer → OEM)",
    color: { bg: "var(--scenario-unhappy-4-bg)", text: "var(--scenario-unhappy-4-text)" },
  },
  "unhappy-5": {
    path: "unhappy",
    number: 5,
    label: "Wrong / rejected dealer mapping",
    color: { bg: "var(--scenario-unhappy-5-bg)", text: "var(--scenario-unhappy-5-text)" },
  },
  "unhappy-6": {
    path: "unhappy",
    number: 6,
    label: "Ownership conflict",
    color: { bg: "var(--scenario-unhappy-6-bg)", text: "var(--scenario-unhappy-6-text)" },
  },
  "unhappy-7": {
    path: "unhappy",
    number: 7,
    label: "Out-of-order events",
    color: { bg: "var(--scenario-unhappy-7-bg)", text: "var(--scenario-unhappy-7-text)" },
  },
  "unhappy-8": {
    path: "unhappy",
    number: 8,
    label: "Consent / privacy mismatch",
    color: { bg: "var(--scenario-unhappy-8-bg)", text: "var(--scenario-unhappy-8-text)" },
  },
  "unhappy-9": {
    path: "unhappy",
    number: 9,
    label: "Dealer rejects enquiry (spam / junk only)",
    color: { bg: "var(--scenario-unhappy-9-bg)", text: "var(--scenario-unhappy-9-text)" },
  },
  "unhappy-10": {
    path: "unhappy",
    number: 10,
    label: "SLA breach",
    color: { bg: "var(--scenario-unhappy-10-bg)", text: "var(--scenario-unhappy-10-text)" },
  },
};

const INVALID_DATA_ERROR_CODES = new Set(["FIELD_MAPPING_INVALID", "LEAD_VALIDATION_FAILED"]);

function scenarioKeyFromStoredName(name) {
  const match = /^(happy|unhappy)\s+(\d+)$/i.exec((name || "").trim());
  if (!match) return null;
  return `${match[1].toLowerCase()}-${match[2]}`;
}

function classifyDealerLog(row) {
  // Recorded but not applied at the dealer (e.g. dealer updates switched off).
  if (row.status === "SKIPPED") {
    return {
      special: true,
      label: row.happy_unhappy_path_message || "Not applied at the dealer",
      tone: "warning",
    };
  }

  if (row.happy_unhappy_path_name) {
    if (row.happy_unhappy_path_name.startsWith("Connection Test")) {
      return {
        special: true,
        label: row.happy_unhappy_path_name,
        tone: row.happy_unhappy_path_name.endsWith("Failed") ? "danger" : "success",
      };
    }

    const key = scenarioKeyFromStoredName(row.happy_unhappy_path_name);
    const known = key && DEALER_LOG_SCENARIOS[key];
    if (known) {
      return { ...known, label: row.happy_unhappy_path_message || known.label };
    }

    return {
      special: true,
      label: row.happy_unhappy_path_message || row.happy_unhappy_path_name,
      tone: "neutral",
    };
  }

  return classifyDealerLogLegacy(row);
}

function classifyDealerLogLegacy(row) {
  if (row.operation === "TEST_CONNECTION") {
    return {
      special: true,
      label: row.status === "SUCCESS" ? "Connection Test" : "Connection Test Failed",
      tone: row.status === "SUCCESS" ? "success" : "danger",
    };
  }

  if (row.status === "SUCCESS") {
    return row.direction === "EXTERNAL_CRM_TO_ZOHO"
      ? DEALER_LOG_SCENARIOS["happy-2"]
      : DEALER_LOG_SCENARIOS["happy-1"];
  }

  if (row.direction === "EXTERNAL_CRM_TO_ZOHO") {
    return DEALER_LOG_SCENARIOS["unhappy-4"];
  }

  const code = (row.error_message || "").trim();
  if (INVALID_DATA_ERROR_CODES.has(code)) {
    return DEALER_LOG_SCENARIOS["unhappy-2"];
  }
  return DEALER_LOG_SCENARIOS["unhappy-1"];
}

// Activity-log rows use SUCCESS / FAILED — separate from the top-level
// Connected / Not Connected badge, which uses the dealer_integrations
// status vocabulary.
function logStatusBadge(status) {
  if (status === "SUCCESS") return <Badge tone="active" fixed>Success</Badge>;
  if (status === "FAILED") return <Badge tone="danger" fixed>Failed</Badge>;
  if (status === "SKIPPED") return <Badge tone="warning" fixed>Skipped</Badge>;
  return <Badge tone="neutral" fixed>{status || "—"}</Badge>;
}

export {
  DEALER_LOG_SCENARIOS,
  INVALID_DATA_ERROR_CODES,
  scenarioKeyFromStoredName,
  classifyDealerLog,
  classifyDealerLogLegacy,
  logStatusBadge,
};
