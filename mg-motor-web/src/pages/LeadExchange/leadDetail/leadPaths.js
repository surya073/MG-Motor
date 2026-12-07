/**
 * leadPaths.js
 * -----------------------------------------------------------------------
 * Happy / Unhappy integration paths and how a lead is matched to one: by the
 * stored scenario label, the sync status, or the lead status (resolveDisplayPath).
 */

const STATUS_TONES = {
  "Update Pending": "neutral",
  "Not Contacted": "neutral",
  Contacted: "info",
  "Follow-up 1": "info",
  "Follow-up 2": "info",
  "In Progress": "warning",
  "Contact in Future": "warning",
  Converted: "success",
  Won: "success",
  Lost: "danger",
  "Lost Lead": "danger",
  Dropped: "danger",
  "Not Qualified": "danger",
  Rejected: "danger",
  "Junk Lead": "danger",
  Junk: "danger",
  Spam: "danger",
  "Dealer Unavailable": "danger",
  "Unattended Alert": "danger",
  Removed: "danger",
  "Consent Hold": "danger",
};

/* ----------------------------------------------------------------
   HAPPY PATHS
------------------------------------------------------------------ */

const HAPPY_PATHS = [
  {
    id: "Happy 1",
    type: "happy",
    title: "New enquiry routed successfully",
    trigger: "OEM CRM",
    match: ["Update Pending", "Not Contacted"],
    description:
      "Enquiry created in the OEM, mandatory fields validated, dealer resolved by postcode, and pushed to the dealer CRM successfully.",
    outcome: "Status moves Update Pending → Not Contacted once the dealer acknowledges receipt.",
  },
  {
    id: "Happy 2",
    type: "happy",
    title: "Dealer progresses enquiry (status sync)",
    trigger: "Dealer CRM",
    match: [
      "Follow-up 1",
      "Follow-up 2",
      "Contacted",
      "Contact in Future",
      "Not Qualified",
      "Dropped",
      "Lost",
      "Lost Lead",
      "Converted",
      "Won",
      "Delivered",
    ],
    description:
      "Dealer is actively working the lead in their own CRM; each status change syncs back to the OEM automatically.",
    outcome: "OEM status mirrors the dealer pipeline in real time, plus a daily reconcile.",
  },
  {
    id: "Happy 3",
    type: "happy",
    title: "Duplicate detected",
    trigger: "Middleware",
    match: ["Duplicate", "Linked", "DUPLICATE_LINKED"],
    description:
      "A new enquiry matched every configured mandatory business field for the same dealer within 15 minutes and was safely linked instead of being sent twice.",
    outcome: "No duplicate dealer record created; existing record linked with an audit note.",
  },
  {
    id: "Happy 4",
    type: "happy",
    title: "Integration recovery (replay)",
    trigger: "Scheduler",
    match: ["Replayed", "Recovered"],
    description:
      "Connectivity was restored after an outage and queued enquiries were replayed in order without creating duplicates.",
    outcome: "All valid enquiries delivered exactly once after recovery.",
  },
  {
    id: "Happy 5",
    type: "happy",
    title: "Data synchronisation (dealer → OEM)",
    trigger: "Dealer CRM",
    match: ["Synced", "Reconciled"],
    description:
      "Dealer-side field updates are mapped back to the OEM using per-field source-of-truth ownership rules.",
    outcome: "Both systems reflect the agreed source-of-truth data.",
  },
];

/* ----------------------------------------------------------------
   UNHAPPY PATHS
------------------------------------------------------------------ */

const UNHAPPY_PATHS = [
  {
    id: "Unhappy 1",
    type: "unhappy",
    title: "API / integration failure",
    trigger: "Middleware",
    match: ["Retry Pending", "Retrying", "DELIVERY_FAILED", "RETRY_EXHAUSTED"],
    description:
      "Push to the dealer failed with a timeout, 5xx, or connection error — a recoverable failure.",
    outcome:
      "Kept and retried with backoff for up to 24h; IT/FI alerted; included in the 12pm error report.",
  },
  {
    id: "Unhappy 2",
    type: "unhappy",
    title: "Invalid / missing data",
    trigger: "Middleware",
    match: ["Quarantined", "Data Error", "Validation Failed", "VALIDATION_HOLD"],
    description:
      "A mandatory field was missing or failed validation on ingest from the OEM. Not recoverable — no retry.",
    outcome: "Rejected / quarantined and logged for correction; the dealer CRM is never called.",
  },
  {
    id: "Unhappy 3",
    type: "unhappy",
    title: "Dealer unavailable",
    trigger: "Scheduler",
    match: ["Dealer Unavailable"],
    description: "The mapped dealer is inactive and the 24h retry window has been exhausted.",
    outcome:
      "Moved to a holding queue; status set to Dealer Unavailable; alert raised for admin re-route.",
  },
  {
    id: "Unhappy 4",
    type: "unhappy",
    title: "Status update failure (dealer → OEM)",
    trigger: "Middleware",
    match: ["Sync Failed"],
    description: "A dealer update was received but writing it back to the OEM failed.",
    outcome: "Retried with backoff and reconciled once successful; alert raised if it persists.",
  },
  {
    id: "Unhappy 5",
    type: "unhappy",
    title: "Wrong / rejected dealer mapping",
    trigger: "Middleware",
    match: ["Routing Exception", "ROUTING_HOLD"],
    description:
      "Postcode routing resolved to no dealer, an ambiguous dealer, or an invalid mapping.",
    outcome: "Held as a routing exception until the mapping is corrected, then reprocessed.",
  },
  {
    id: "Unhappy 6",
    type: "unhappy",
    title: "Ownership conflict",
    trigger: "Middleware",
    match: ["Ownership Conflict", "OWNERSHIP_CONFLICT"],
    description: "OEM and dealer updated the same field on the same enquiry at the same time.",
    outcome: "Resolved automatically using field-level source-of-truth and timestamp rules.",
  },
  {
    id: "Unhappy 7",
    type: "unhappy",
    title: "Out-of-order events",
    trigger: "Middleware",
    match: ["Pending Sequence", "PENDING_SEQUENCE"],
    description: "A status update arrived before its enquiry-created record existed.",
    outcome: "Held in a buffer and released once the prerequisite record exists.",
  },
  {
    id: "Unhappy 8",
    type: "unhappy",
    title: "Consent / privacy mismatch",
    trigger: "Middleware",
    match: ["Consent Hold", "CONSENT_HOLD"],
    description: "Consent or privacy data was missing or mismatched.",
    outcome:
      "Held/flagged until consent is validated; marketing-dependent data withheld until then.",
  },
  {
    id: "Unhappy 9",
    type: "unhappy",
    title: "Dealer rejects enquiry",
    trigger: "Dealer CRM",
    match: ["Junk", "Junk Lead", "Spam", "Junk Lead / Spam"],
    description: "The dealer explicitly marked the enquiry as spam or junk.",
    outcome: "MG status is set to Not Qualified; the dealer's own rejection wording is retained and shown in the activity log below, and alerts support.",
  },
  {
    id: "Unhappy 10",
    type: "unhappy",
    title: "SLA breach",
    trigger: "Scheduler",
    match: ["Unattended Alert"],
    description: "The dealer received the enquiry but took no action within 24 hours.",
    outcome: "Escalated; status set to Unattended Alert; dealer notified to action it.",
  },
  {
    id: "Unhappy 11",
    type: "unhappy",
    title: "Partial transaction",
    trigger: "Middleware",
    match: ["Reconciling", "ACK_UNRESOLVED"],
    description: "The OEM recorded the enquiry but dealer creation failed, leaving a mismatch.",
    outcome: "A reconciliation job re-attempts delivery or flags the mismatch for review.",
  },
  {
    id: "Unhappy 12",
    type: "unhappy",
    title: "Dealer CRM migration / offboarding",
    trigger: "Scheduler",
    match: ["Re-routing"],
    description: "The dealer changed CRM or left the network while the enquiry was still open.",
    outcome: "Re-routed to the next closest dealer without creating duplicates.",
  },
];

/* ----------------------------------------------------------------
   Helpers
------------------------------------------------------------------ */

function normalize(value) {
  return (value ?? "").toString().trim().toLowerCase().replace(/[-_]+/g, " ");
}

function findScenarioForStatus(status, scenarios) {
  const normalizedTarget = normalize(status);
  if (!normalizedTarget) return null;

  return (
    scenarios.find((scenario) =>
      scenario.match.some((candidate) => normalize(candidate) === normalizedTarget)
    ) || null
  );
}

function matchPathScenario(lead) {
  const all = [...UNHAPPY_PATHS, ...HAPPY_PATHS];

  return (
    findScenarioForStatus(lead.lead_status, all) || findScenarioForStatus(lead.sync_status, all)
  );
}

/**
 * The scenario implied by the lead's SYNC state alone.
 *
 * lead_status is the business status (Not Contacted, Contacted, Lost...),
 * sync_status is the integration state (VALIDATION_HOLD, CONSENT_HOLD...).
 * A lead can legitimately hold both at once: the dealer has not actioned it
 * yet AND delivery is blocked on a bad mobile number. Only the sync state
 * describes the integration path, so a held lead must be resolved from it.
 */
function matchSyncScenario(lead) {
  return findScenarioForStatus(lead.sync_status, [...UNHAPPY_PATHS, ...HAPPY_PATHS]);
}

function classifyPath(lead) {
  const match = matchPathScenario(lead);

  if (match) {
    return match;
  }

  return {
    id: "Unclassified",
    type: "neutral",
    title: "Status not yet mapped",
    trigger: "—",
    description: `Neither lead_status ("${lead.lead_status || "—"}") nor sync_status ("${
      lead.sync_status || "—"
    }") matches a known Happy/Unhappy scenario yet.`,
    outcome:
      "Update the match lists in LeadDetailView.jsx once the real backend status values are confirmed.",
  };
}

/**
 * Resolves which Integration Path scenario to display for this lead.
 *
 * FIX: previously this trusted lead.happy_unhappy_path_name unconditionally
 * whenever it was non-empty — but that field is written by a SEPARATE
 * backend call (writeLog's mirror block) from the one that sets
 * lead_status (handleConsentMismatch / recordOutboundFailureAndCheckEscalation
 * etc write lead_status directly). If the mirror write ever lags, fails
 * silently, or simply hasn't run yet for the lead's CURRENT status, the
 * stored name goes stale — e.g. lead_status correctly says "Consent Hold"
 * but happy_unhappy_path_name still holds an old "Unhappy 1" from a
 * previous failed attempt. Since a stale string is still truthy, the old
 * code would display the wrong badge even though the pill (driven by
 * lead_status directly) was correct.
 *
 * Explicit hold states take priority so a stale audit mirror cannot hide
 * an active fault. Otherwise the backend's stored scenario is authoritative;
 * this preserves outcomes such as Happy 4 recovery even when the business
 * status itself has already returned to Not Contacted.
 */
function resolveDisplayPath(lead) {
  const liveMatch = matchPathScenario(lead);
  const urgentSyncStates = new Set([
    "validation hold",
    "consent hold",
    "routing hold",
    "delivery failed",
    "failed critical",
    "sla breach",
    "reconcile mismatch",
    "held",
    "retry exhausted",
    "ack unresolved",
  ]);

  // BUG THIS FIXES: this branch used to return `liveMatch`, but
  // matchPathScenario resolves lead_status FIRST — and "Not Contacted" is
  // Happy 1's own MG status. So a lead held on VALIDATION_HOLD with
  // lead_status "Not Contacted" was displayed as Happy 1: the guard meant to
  // surface an active fault was announcing a successful delivery instead,
  // overriding the correct Unhappy 2 the backend had already recorded.
  // A held lead must be described by its SYNC state, never its business
  // status, so resolve from sync_status and fall back to the stored
  // scenario rather than to lead_status.
  if (urgentSyncStates.has(normalize(lead.sync_status))) {
    const heldMatch = matchSyncScenario(lead);
    if (heldMatch) return heldMatch;

    const storedHeld = [...HAPPY_PATHS, ...UNHAPPY_PATHS].find(
      (scenario) => scenario.id === lead.happy_unhappy_path_name
    );
    if (storedHeld) return storedHeld;
  }

  if (lead.happy_unhappy_path_name) {
    const configured = [...HAPPY_PATHS, ...UNHAPPY_PATHS].find(
      (scenario) => scenario.id === lead.happy_unhappy_path_name
    );
    if (configured) return configured;
    return {
      id: lead.happy_unhappy_path_name,
      type: /^happy/i.test(lead.happy_unhappy_path_name) ? "happy" : "unhappy",
      title: lead.happy_unhappy_path_message || lead.happy_unhappy_path_name,
      trigger: "—",
      description: lead.happy_unhappy_path_message || "",
    };
  }

  if (liveMatch) return liveMatch;

  return classifyPath(lead);
}

export {
  STATUS_TONES,
  HAPPY_PATHS,
  UNHAPPY_PATHS,
  normalize,
  findScenarioForStatus,
  matchPathScenario,
  matchSyncScenario,
  classifyPath,
  resolveDisplayPath,
};
