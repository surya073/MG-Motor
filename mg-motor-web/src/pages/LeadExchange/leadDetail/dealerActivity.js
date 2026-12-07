import { Activity, Bot, Mail, MessageSquare, Phone, StickyNote, UserRound } from "lucide-react";
import { parseFieldChanges } from "./fieldChanges";

/**
 * dealerActivity.js
 * -----------------------------------------------------------------------
 * Dealer CRM activities (calls, emails, notes...) shown on a lead: labels,
 * kinds, Sydney-time formatting, and the follow-up each status change expects.
 */

const DEALER_ACTIVITY_LABELS = {
  phone: "Phone call",
  sms: "SMS",
  ai_sms: "AI SMS",
  email: "Email",
  note: "Note",
  in_person: "In person",
};

function dealerActivityLabel(type) {
  const key = String(type || "").toLowerCase();
  if (DEALER_ACTIVITY_LABELS[key]) return DEALER_ACTIVITY_LABELS[key];
  const words = key.replace(/[_-]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "Activity";
}

// Dealer times are UTC ISO strings; shown in Sydney time, e.g. "25 Nov 2026, 11:39 am".
function formatDealerActivityTime(value) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("en-AU", {
    timeZone: "Australia/Sydney",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/* Activity-based Follow-up 1 / 2 (Dealer Studio): a dealer activity moved MG's status
   from Not Contacted. The backend keeps the reason on the status change in the log's
   field_changes: { trigger: "DEALER_ACTIVITY", activity_count, activities: [{ id, type, user, at }] }. */

const ACTIVITY_TRIGGER = "DEALER_ACTIVITY";

const ORDINALS = ["First", "Second"];

function describeDealerActivity(activity) {
  const who = activity?.user ? ` by ${activity.user}` : "";
  return `${dealerActivityLabel(activity?.type)}${who}, ${formatDealerActivityTime(activity?.at)}`;
}

// "First dealer activity: Phone call by Sam Taylor, 25 Nov 2026, 11:39 am"; with two
// (straight to Follow-up 2) both are named.
function activityFollowUpReason(statusChange) {
  if (statusChange?.trigger !== ACTIVITY_TRIGGER || !Array.isArray(statusChange.activities)) return null;
  const list = statusChange.activities;
  if (list.length === 0) return null;
  if (list.length === 1) {
    const ordinal = statusChange.to === "Follow-up 2" ? "Second" : "First";
    return `${ordinal} dealer activity: ${describeDealerActivity(list[0])}`;
  }
  return list.map((activity, i) => `${ORDINALS[i] || "Next"} dealer activity: ${describeDealerActivity(activity)}`).join(" · ");
}

/**
 * From the timeline (oldest first): which dealer activity triggered which follow-up,
 * as { [activityId]: "Follow-up 1" | "Follow-up 2" }, and the activity change behind
 * the lead's current status (null when the status was not set by an activity).
 */
function activityFollowUps(timeline, currentStatus) {
  const byActivity = {};
  let current = null;
  (timeline || []).forEach((entry) => {
    const change = parseFieldChanges(entry).find((c) => c.field === "lead_status");
    if (change?.trigger !== ACTIVITY_TRIGGER || !Array.isArray(change.activities)) return;
    const twoAtOnce = change.activities.length > 1;
    change.activities.forEach((activity, i) => {
      if (!activity?.id) return;
      byActivity[activity.id] = twoAtOnce ? (i === 0 ? "Follow-up 1" : "Follow-up 2") : change.to;
    });
    current = change;
  });
  // The latest activity change counts only if it is still what MG shows.
  if (current && current.to !== currentStatus) current = null;
  return { byActivity, current };
}

const SYDNEY = "Australia/Sydney";

// Each activity kind: label, plural for counts/filters, icon and colour tone.
const ACTIVITY_KINDS = {
  phone: { label: "Call", plural: "Calls", Icon: Phone, tone: "call" },
  sms: { label: "SMS", plural: "SMS", Icon: MessageSquare, tone: "sms" },
  ai_sms: { label: "AI SMS", plural: "AI SMS", Icon: Bot, tone: "ai" },
  email: { label: "Email", plural: "Emails", Icon: Mail, tone: "email" },
  note: { label: "Note", plural: "Notes", Icon: StickyNote, tone: "note" },
  in_person: { label: "In person", plural: "In person", Icon: UserRound, tone: "person" },
};

function activityKind(type) {
  const key = String(type || "").toLowerCase();
  const label = dealerActivityLabel(key);
  return { key: key || "other", ...(ACTIVITY_KINDS[key] || { label, plural: label, Icon: Activity, tone: "other" }) };
}

const dayKey = (date) => new Intl.DateTimeFormat("en-CA", { timeZone: SYDNEY }).format(date);

const timeOnly = (date) => date.toLocaleTimeString("en-AU", { timeZone: SYDNEY, hour: "numeric", minute: "2-digit" });

function dayLabel(date, now = new Date()) {
  const key = dayKey(date);
  if (key === dayKey(now)) return "Today";
  if (key === dayKey(new Date(now.getTime() - 86400000))) return "Yesterday";
  return date.toLocaleDateString("en-AU", { timeZone: SYDNEY, weekday: "short", day: "numeric", month: "short", year: "numeric" });
}

function timeAgo(date, now = new Date()) {
  const minutes = Math.round((now - date) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

const toDate = (value) => {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date : null;
};

const LONG_DESCRIPTION = 180;

export {
  DEALER_ACTIVITY_LABELS,
  dealerActivityLabel,
  formatDealerActivityTime,
  ACTIVITY_TRIGGER,
  ORDINALS,
  describeDealerActivity,
  activityFollowUpReason,
  activityFollowUps,
  SYDNEY,
  ACTIVITY_KINDS,
  activityKind,
  dayKey,
  timeOnly,
  dayLabel,
  timeAgo,
  toDate,
  LONG_DESCRIPTION,
};
