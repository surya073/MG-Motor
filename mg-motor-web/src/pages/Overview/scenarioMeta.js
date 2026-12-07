/**
 * scenarioMeta.js
 * -----------------------------------------------------------------------
 * Label, tone and description of each Happy / Unhappy scenario code. Used by
 * the Overview dashboard, the Integrations page and the navbar search, so it
 * lives apart from the (lazy-loaded) Overview page.
 */

// Trigger source + plain-English description per Happy/Unhappy scenario.
// This is DISPLAY TEXT ONLY — every count, dealer-affected number and
// timestamp shown next to it comes from the real integration_logs rows
// the backend returns; this map never supplies a number. Matches the
// same 15-path register already used in LeadDetailView.jsx and
// pathPolicyService.js, so a lead's detail view and this dashboard never
// disagree on what a given path means.
//
// `stage` is ALSO display-only: it says which point in the Lead Exchange
// pipeline (see PIPELINE_STAGES in ProcessPathCard.jsx) this scenario
// concerns, so the process-timeline visualization can highlight where a
// path succeeds or fails. It is a categorisation of the scenario's own
// existing description above, not a measurement — there is no per-step
// pass/fail count anywhere in the data, so the timeline never shows one.
const SCENARIO_META = {
  "Happy 1": { trigger: "OEM CRM", description: "New enquiry validated and routed to the dealer CRM successfully.", stage: "delivered" },
  "Happy 2": { trigger: "Dealer CRM", description: "Dealer progresses the enquiry; status changes sync back automatically.", stage: "synced" },
  "Happy 3": { trigger: "Middleware", description: "A duplicate enquiry was detected and safely linked instead of resent.", stage: "validated" },
  "Happy 4": { trigger: "Scheduler", description: "Delivery recovered after an outage; queued enquiries replayed without duplicates.", stage: "delivered" },
  "Happy 5": { trigger: "Dealer CRM", description: "Dealer-side field updates synchronised back to the OEM.", stage: "synced" },
  "Unhappy 1": { trigger: "Middleware", description: "Push to the dealer failed (timeout / 5xx / connection error) — retried automatically.", stage: "delivered" },
  "Unhappy 2": { trigger: "Middleware", description: "Mandatory data missing or invalid on ingest — held, not retried.", stage: "validated" },
  "Unhappy 3": { trigger: "Scheduler", description: "Dealer unavailable — failure unresolved past the 24h escalation window.", stage: "delivered" },
  "Unhappy 4": { trigger: "Middleware", description: "A dealer status update could not be written back to the OEM.", stage: "synced" },
  "Unhappy 5": { trigger: "Middleware", description: "Routing failed — no dealer, ambiguous dealer, or invalid mapping.", stage: "routed" },
  "Unhappy 6": { trigger: "Middleware", description: "OEM and dealer both changed the same field — resolved by ownership rules.", stage: "synced" },
  "Unhappy 7": { trigger: "Middleware", description: "A status update arrived before its enquiry record existed — held for replay.", stage: "synced" },
  "Unhappy 8": { trigger: "Middleware", description: "Consent/privacy data missing or mismatched — held pending validation.", stage: "validated" },
  "Unhappy 9": { trigger: "Dealer CRM", description: "Dealer explicitly marked the enquiry as spam or junk.", stage: "synced" },
  "Unhappy 10": { trigger: "Scheduler", description: "Dealer took no action within the SLA window — escalated.", stage: "synced" },
  "Unhappy 11": { trigger: "Middleware", description: "Partial transaction — OEM recorded delivery but the dealer record is missing.", stage: "delivered" },
  "Unhappy 12": { trigger: "Scheduler", description: "Dealer CRM migration/offboarding — enquiry re-routed.", stage: "routed" },
};

export {
  SCENARIO_META,
};
