import { activityFollowUpReason } from "./dealerActivity";
import { parseFieldChanges } from "./fieldChanges";
/**
 * timelineFormat.js
 * -----------------------------------------------------------------------
 * Formatting of a lead's activity timeline entries: field names, dates,
 * enquiry outcomes, field changes, dealer notes and the scenario of each log.
 */

function formatFieldName(key) {
  return key
    .split("_")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

// Activity dates arrive as plain yyyy-MM-dd (MG's Zoho date fields): shown as 20 Nov 2026,
// without a timezone shift. Anything else is shown as it is.
function formatActivityDate(value) {
  const text = String(value ?? "").trim();
  if (!text) return "—";
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (!match) return text;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return date.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

// MG stores a retail sale as "Purchase"; its picklist label is Retail Order.
// MG's Enquiry_Outcome picklist stores some values under a different label
// (read from MG's live field metadata, 1 Dec 2026); show the label MG staff see.
const ENQUIRY_OUTCOME_LABELS = {
  purchase: "Retail Order",
  "on-sold": "On-Sold Demo",
  "no outcome": "Outcome Pending",
  "outcome not required": "Actioned",
  unattended: "Not Qualified",
  "showroom appointment": "Showroom Presentation",
};

function formatEnquiryOutcome(value) {
  const text = String(value ?? "").trim();
  if (!text || text === "-None-") return "—";
  return ENQUIRY_OUTCOME_LABELS[text.toLowerCase()] || text;
}

function formatBoolean(value) {
  if (value === true || value === "true") return "Yes";
  if (value === false || value === "false") return "No";
  return "—";
}

/**
 * The human-readable half of an error_message.
 *
 * The backend records "CODE: detail" — e.g.
 *   LEAD_VALIDATION_FAILED: postcode is empty — Must be a valid four-digit
 *   Australian postcode
 * The code is for logs; the operator needs the part after it, which names
 * the field, what it holds and the rule it broke. A bare code with no
 * detail is not worth surfacing, so it is dropped.
 */
function errorDetailText(entry) {
  const raw = (entry.error_message || "").trim();
  if (!raw) return null;
  const separator = raw.indexOf(": ");
  if (separator === -1) return null;
  const detail = raw.slice(separator + 2).trim();
  return detail || null;
}

// Entries describing the dealer's response rather than a field change.
const DEALER_NOTE_FIELDS = new Set(["dealer_error", "dealer_response"]);

// What the dealer CRM said about an outbound attempt, as recorded by the
// adapter: what it did with an update (e.g. Fusion parked it for a person to
// accept, or ignored unmapped fields), or its error (status, problem
// title/detail, reference id, Retry-After).
function dealerNotes(changes) {
  const notes = [];
  const response = changes.find((c) => c.field === "dealer_response");
  if (response?.update_mode === "manual") notes.push("Awaiting dealer acceptance");
  if (response?.enquiry_linked === false) notes.push("Not yet in the dealer's pipeline");
  if (response?.ignored_fields?.length) notes.push(`Dealer ignored: ${response.ignored_fields.join(", ")}`);
  const error = changes.find((c) => c.field === "dealer_error");
  if (error) {
    const said = [error.title, error.detail].filter(Boolean).join(" — ");
    const ref = error.instance ? ` (ref ${error.instance})` : "";
    notes.push(`Dealer${error.status ? ` HTTP ${error.status}` : ""}: ${said || "error"}${ref}`);
    if (error.retryAfter != null) notes.push(`retry after ${error.retryAfter} s`);
  }
  return notes;
}

function timelineDetailText(entry) {
  const changes = parseFieldChanges(entry);
  // A failure usually carries no field changes - nothing was written. The
  // reason it failed is the only useful detail, and without this the
  // timeline showed the generic scenario title and nothing else, leaving
  // "Invalid / missing data" with no indication of WHICH field.
  if (changes.length === 0) return errorDetailText(entry);

  const deliveryTiming = changes.find((c) => c.field === "delivery_timing");
  if (deliveryTiming) {
    const notes = dealerNotes(changes);
    // A FAILED attempt's timing alone never says why it failed — e.g.
    // DEALER_ACK_MISSING_ID carries a diagnostic naming the dealer
    // response's actual field names, which is far more actionable than a
    // duration number. A successful attempt (acknowledged_at set) has no
    // error detail anyway, so it keeps showing timing as before.
    if (deliveryTiming.failed_at) {
      const detail = errorDetailText(entry);
      if (detail || notes.length > 0) return [detail, ...notes].filter(Boolean).join(" · ");
    }
    const resultTime = deliveryTiming.acknowledged_at || deliveryTiming.failed_at || "—";
    return [
      `Sent ${deliveryTiming.sent_at || "—"} · result ${resultTime} · ${deliveryTiming.duration_ms ?? "—"} ms`,
      ...notes,
    ].join(" · ");
  }

  const duplicateLink = changes.find((c) => c.field === "duplicate_link");
  if (duplicateLink) {
    const gap = duplicateLink.gap_minutes == null ? "unknown" : Number(duplicateLink.gap_minutes).toFixed(1);
    return `Linked ${duplicateLink.to || "—"} to ${duplicateLink.from || "—"} · ${gap} min gap`;
  }

  const statusChange = changes.find((c) => c.field === "lead_status");
  const otherChanges = changes.filter((c) => c.field !== "lead_status" && !DEALER_NOTE_FIELDS.has(c.field));

  // A dealer edit can change the status and other fields together; show
  // every field that changed, not just the status.
  const parts = [];
  if (statusChange) {
    parts.push(`Status changed: ${statusChange.from || "—"} → ${statusChange.to || "—"}`);
    // Activity-based Follow-up 1 / 2: which dealer activity moved the status.
    const activityReason = activityFollowUpReason(statusChange);
    if (activityReason) parts.push(activityReason);
    // Unhappy 9: MG status is normalized to "Not Qualified" regardless of
    // the dealer's own wording (Junk Lead / Spam / etc.), so surface that
    // original wording here as the rejection reason — otherwise it would
    // only be visible in the entry's title, not the detail line.
    if (
      /^unhappy 9/i.test(entry.happy_unhappy_path_name || "") &&
      statusChange.raw_dealer_value &&
      statusChange.raw_dealer_value !== statusChange.to
    ) {
      parts.push(`Dealer rejection reason: "${statusChange.raw_dealer_value}"`);
    }
  }
  otherChanges.forEach((c) => {
    parts.push(`${formatFieldName(c.field)}: "${c.from || "—"}" → "${c.to || "—"}"`);
  });
  // A skipped update carries only what the dealer said (no timing).
  parts.push(...dealerNotes(changes));

  return parts.length > 0 ? parts.join(" · ") : null;
}

function scenarioFromLog(entry) {
  const name = (entry.happy_unhappy_path_name || "").trim();
  const isHappy = /^happy/i.test(name);
  const isUnhappy = /^unhappy/i.test(name);
  return {
    id: name || null,
    tone: isHappy ? "happy" : isUnhappy ? "unhappy" : "neutral",
    label: entry.happy_unhappy_path_message || name || entry.operation || "Activity",
  };
}

// Every distinct Happy/Unhappy scenario this lead has passed through,
// in the order it first happened — used to show the lead's full
// "journey" (e.g. Happy 1 → Happy 2 → Happy 5) rather than only its
// current/latest state.
function getDistinctPaths(timeline) {
  const seen = new Map();
  timeline.forEach((entry) => {
    const name = (entry.happy_unhappy_path_name || "").trim();
    if (!name || seen.has(name)) return;
    seen.set(name, {
      id: name,
      type: /^happy/i.test(name) ? "happy" : "unhappy",
      message: entry.happy_unhappy_path_message || name,
    });
  });
  return Array.from(seen.values());
}

export {
  formatFieldName,
  formatActivityDate,
  ENQUIRY_OUTCOME_LABELS,
  formatEnquiryOutcome,
  formatBoolean,
  errorDetailText,
  DEALER_NOTE_FIELDS,
  dealerNotes,
  timelineDetailText,
  scenarioFromLog,
  getDistinctPaths,
};
