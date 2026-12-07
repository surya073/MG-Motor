import { useCallback, useEffect, useState } from "react";
import { adminDashboardService } from "../../../services/api/adminDashboardService";
import { useAlerts } from "../../../ui/Alerts/Alerts";
import { isValidAustralianMobile } from "../../../utils/mobileValidation";
import { activityFollowUps, describeDealerActivity } from "./dealerActivity";
import { crmBadgeTone } from "./detailParts";
import { normalize, resolveDisplayPath } from "./leadPaths";
import { errorDetailText, getDistinctPaths } from "./timelineFormat";

/**
 * useLeadDetail.js
 * -----------------------------------------------------------------------
 * State and actions of the lead detail view: loads the lead's timeline and
 * dealer activities, works out its display path and follow-ups, and handles
 * the admin's edit of the lead's contact fields.
 */
export function useLeadDetail({ lead, onLeadChanged }) {
  const [copied, setCopied] = useState(null);
  const [timeline, setTimeline] = useState([]);
  const [timelineLoading, setTimelineLoading] = useState(true);
  const [timelineOffcanvasOpen, setTimelineOffcanvasOpen] = useState(false);
  const [dealerActivities, setDealerActivities] = useState({ available: true, activities: [] });
  const [dealerActivitiesLoading, setDealerActivitiesLoading] = useState(true);
  const [activityModalOpen, setActivityModalOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(() => new Date());
  const { showAlert } = useAlerts();

  // quiet = a refresh: keep showing the current timeline instead of the skeleton.
  const loadTimeline = useCallback(async ({ quiet = false } = {}) => {
    if (!lead.crm_record_id) {
      setTimelineLoading(false);
      return;
    }
    if (!quiet) setTimelineLoading(true);
    try {
      const rows = await adminDashboardService.getLeadTimeline(lead.crm_record_id);
      setTimeline(rows || []);
    } catch (err) {
      if (!quiet) setTimeline([]);
      else throw err;
    } finally {
      setTimelineLoading(false);
    }
  }, [lead.crm_record_id]);

  useEffect(() => {
    loadTimeline().catch(() => {});
  }, [loadTimeline]);

  // Calls, SMS, emails and notes the dealer logged in their CRM (Dealer Studio today).
  const loadDealerActivities = useCallback(async ({ quiet = false } = {}) => {
    if (!lead.crm_record_id) {
      setDealerActivitiesLoading(false);
      return;
    }
    if (!quiet) setDealerActivitiesLoading(true);
    try {
      setDealerActivities(await adminDashboardService.getLeadDealerActivities(lead.crm_record_id));
    } catch (err) {
      if (!quiet) setDealerActivities({ available: false, activities: [] });
      else throw err;
    } finally {
      setDealerActivitiesLoading(false);
    }
  }, [lead.crm_record_id]);

  useEffect(() => {
    loadDealerActivities().catch(() => {});
  }, [loadDealerActivities]);

  // Reloads the lead (and the list behind it), its activity timeline and dealer activity.
  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await Promise.all([onLeadChanged?.(), loadTimeline({ quiet: true }), loadDealerActivities({ quiet: true })]);
      setUpdatedAt(new Date());
    } catch (err) {
      showAlert("error", "Couldn't refresh this lead. Try again.");
    } finally {
      setRefreshing(false);
    }
  };

  // Lock background scroll while the offcanvas is open.
  useEffect(() => {
    if (timelineOffcanvasOpen) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "";
    }
    return () => {
      document.body.style.overflow = "";
    };
  }, [timelineOffcanvasOpen]);

  const val = (key) => {
    const value = lead[key];
    return value && String(value).trim() ? value : "—";
  };

  const isRemoved = normalize(lead.sync_status) === "removed";

  const mobile = val("mobile_number");
  const email = val("email_address");
  // UI-only flag: an invalid/non-Australian mobile number is never blocked
  // from the dealer CRM push or the normal Happy Path — it's just
  // highlighted here so an operator can follow up if needed.
  const mobileIsInvalid = mobile !== "—" && !isValidAustralianMobile(mobile);

  // FIX: was `lead.happy_unhappy_path_name ? {...} : classifyPath(lead)`,
  // which trusted a possibly-stale stored name over the lead's live
  // status. See resolveDisplayPath's comment above for why.
  const path = resolveDisplayPath(lead);

  const journeyPaths = getDistinctPaths(timeline);

  // Activity-based Follow-up 1 / 2: the reason under the status, and the activity badges.
  const activityFollowUpInfo = activityFollowUps(timeline, lead.lead_status);
  const statusReason = activityFollowUpInfo.current
    ? `Set by dealer activity: ${describeDealerActivity(activityFollowUpInfo.current.activities.at(-1))}`
    : null;

  // Only dealers whose CRM sends activities get the card, plus any lead that already has some.
  const showDealerActivity =
    dealerActivities.available &&
    (crmBadgeTone(lead.dealer_crm || lead.connected_crm) === "studio" || dealerActivities.activities.length > 0);

  // The reason behind the CURRENT path, taken from the most recent failure
  // on this lead. getLeadActivityTimeline returns oldest-first, so the last
  // failing entry is the live one. Only shown while the lead is actually on
  // an unhappy path - a recovered lead should not still display the fault
  // that has since been fixed.
  const latestFailureDetail = (() => {
    if (!path || path.type !== "unhappy") return null;
    for (let i = timeline.length - 1; i >= 0; i -= 1) {
      const detail = errorDetailText(timeline[i]);
      if (detail) return detail;
    }
    return null;
  })();

  const handleCopy = (key, value) => {
    if (!value || value === "—") return;
    navigator.clipboard?.writeText(value);
    setCopied(key);
    setTimeout(() => setCopied(null), 1500);
  };

  return {
    activityFollowUpInfo,
    activityModalOpen,
    copied,
    dealerActivities,
    dealerActivitiesLoading,
    email,
    handleCopy,
    handleRefresh,
    isRemoved,
    journeyPaths,
    latestFailureDetail,
    mobile,
    mobileIsInvalid,
    path,
    refreshing,
    setActivityModalOpen,
    setTimelineOffcanvasOpen,
    showDealerActivity,
    statusReason,
    timeline,
    timelineLoading,
    timelineOffcanvasOpen,
    updatedAt,
    val,
  };
}
