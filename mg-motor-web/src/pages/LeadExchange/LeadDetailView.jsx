import { CarFront, RefreshCw } from "lucide-react";
import {
  ChevronLeftIcon,
  PhoneIcon,
  MailIcon,
  BuildingIcon,
  MegaphoneIcon,
  ArrowRightIcon,
  NoteIcon,
  ClockIcon,
  PencilIcon,
} from "../../ui/icons";
import mgLogo from "../../assets/images/mg-logo-single.png";
import Modal from "../../ui/Modal/Modal";
import { AlertCircleIcon, CopyIcon } from "./leadDetail/icons";
import { ActivityTimeline } from "./leadDetail/ActivityTimeline";
import { DealerActivityList, DealerActivityPanel } from "./leadDetail/DealerActivityPanel";
import { PathChips, StatusPill, crmBadgeTone, initials } from "./leadDetail/detailParts";
import { IntegrationPathCard } from "./leadDetail/IntegrationPathCard";
import { MoreDetailsCard } from "./leadDetail/MoreDetailsCard";
import { TimelineOffcanvas } from "./leadDetail/TimelineOffcanvas";
import { DeliveryActions } from "./leadDetail/DeliveryActions";
import { useLeadDetail } from "./leadDetail/useLeadDetail";
import "./LeadDetailView.css";
import "./MoreDetails.css";

/**
 * LeadDetailView.jsx
 * -----------------------------------------------------------------------
 * One lead's detail view on the Lead Exchange page: customer and enquiry
 * details, its Happy / Unhappy integration path, the activity timeline, the
 * dealer's CRM activities, and the admin edit / delivery actions. Helpers and
 * sections live in ./leadDetail.
 */

export default function LeadDetailView({ lead, onBack, onLeadChanged }) {
  const {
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
  } = useLeadDetail({ lead, onLeadChanged });
  return (
    <div className={`lead-detail${refreshing ? " lead-detail--refreshing" : ""}`}>
      <div className="lead-detail__toolbar">
        <button type="button" className="lead-detail__back" onClick={onBack}>
          <ChevronLeftIcon size={16} />
          Back to Leads
        </button>

        <div className="lead-detail__toolbar-end">
          <span className="lead-detail__updated" aria-live="polite">
            {refreshing
              ? "Refreshing..."
              : `Updated ${updatedAt.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit", second: "2-digit" })}`}
          </span>
          <button
            type="button"
            className={`lead-detail__refresh${refreshing ? " lead-detail__refresh--spinning" : ""}`}
            onClick={handleRefresh}
            disabled={refreshing}
            aria-label="Refresh this lead"
            title="Reload this lead and its activity timeline"
          >
            <RefreshCw size={15} strokeWidth={2.2} />
            Refresh
          </button>
        </div>
        <div className="lead-detail__loadbar" aria-hidden="true" />
      </div>

      {/* ========================================================== HERO ========================================================== */}
      <div className="lead-detail__hero">
        <div className="lead-detail__hero-decor" aria-hidden="true">
          <img src={mgLogo} alt="" className="lead-detail__hero-logo" />
        </div>

        <span className="lead-detail__avatar">{initials(lead.customer_name)}</span>

        <div className="lead-detail__hero-main">
          <div className="lead-detail__hero-top">
            <h1>{lead.customer_name || "Unnamed Customer"}</h1>
            {isRemoved ? <StatusPill status="Removed" /> : <StatusPill status={lead.lead_status} />}
          </div>
          {!isRemoved && statusReason && <p className="lead-detail__status-reason">{statusReason}</p>}

          {/* All distinct scenarios this lead has been through, not just the current one */}
          <PathChips paths={journeyPaths.length > 0 ? journeyPaths : [path]} currentId={path.id} />

          <div className="lead-detail__hero-meta">
            <span className="lead-detail__meta-item">
              <BuildingIcon size={15} />
              {val("dealer_name")}
            </span>
            <span className="lead-detail__meta-divider" />
            <span className="lead-detail__meta-item">
              <ArrowRightIcon size={14} />
              <span className="lead-detail__meta-label">Dealer Code</span>
              {val("dealer_code")}
            </span>
            {/* The dealer's CRM: from the lead list (dealer_crm) or MG's Connected CRM field. */}
            {(lead.dealer_crm || lead.connected_crm) && (
              <>
                <span className="lead-detail__meta-divider" />
                <span
                  className={`lead-detail__crm-badge lead-detail__crm-badge--${crmBadgeTone(lead.dealer_crm || lead.connected_crm)}`}
                  title="Dealer CRM"
                >
                  {lead.dealer_crm || lead.connected_crm}
                </span>
              </>
            )}
            {lead.lead_source && (
              <>
                <span className="lead-detail__meta-divider" />
                <span className="lead-detail__source-badge">
                  <MegaphoneIcon size={13} />
                  {lead.lead_source}
                </span>
              </>
            )}
          </div>

          {val("enquiry_id") !== "—" && (
            <div className="lead-detail__idrow">
              <span className="lead-detail__idchip">
                <span className="lead-detail__idchip-label">Enquiry ID</span>
                <span className="lead-detail__idchip-value">{val("enquiry_id")}</span>
                <button
                  type="button"
                  className="lead-detail__copy-btn"
                  onClick={() => handleCopy("enquiry", val("enquiry_id"))}
                  aria-label="Copy enquiry ID"
                >
                  <CopyIcon />
                </button>
                {copied === "enquiry" && <span className="lead-detail__copied-tag">Copied</span>}
              </span>
            </div>
          )}
        </div>

        <div className="lead-detail__vehicle-highlight">
          <span className="lead-detail__vehicle-icon">
            <CarFront size={22} strokeWidth={1.9} />
          </span>
          <div className="lead-detail__vehicle-content">
            <span className="lead-detail__vehicle-label">Vehicle</span>
            <span className="lead-detail__vehicle-model">{val("vehicle_model")}</span>
          </div>
        </div>
      </div>

      {/* ========================================================== CONTACT INFO ========================================================== */}
      <div className="lead-detail__infobar">
        <div className="lead-detail__infobar-item">
          <span className="lead-detail__infobar-icon">
            <PhoneIcon size={18} />
          </span>
          <div className="lead-detail__infobar-body">
            <span className="lead-detail__infobar-label">Mobile</span>
            <span className="lead-detail__infobar-value">
              {mobile}
              {mobile !== "—" && (
                <button type="button" className="lead-detail__copy-btn" onClick={() => handleCopy("mobile", mobile)} aria-label="Copy mobile number">
                  <CopyIcon />
                </button>
              )}
              {copied === "mobile" && <span className="lead-detail__copied-tag">Copied</span>}
              {mobileIsInvalid && (
                <span className="lead-detail__mobile-warning" title="Invalid Australian mobile number">
                  <AlertCircleIcon /> Invalid Australian Mobile
                </span>
              )}
            </span>
            {mobile !== "—" && (
              <a href={`tel:${mobile}`} className="lead-detail__action-btn lead-detail__action-btn--call">
                <PhoneIcon size={13} />
                Call Now
              </a>
            )}
          </div>
        </div>

        <span className="lead-detail__infobar-divider" />

        <div className="lead-detail__infobar-item">
          <span className="lead-detail__infobar-icon">
            <MailIcon size={18} />
          </span>
          <div className="lead-detail__infobar-body">
            <span className="lead-detail__infobar-label">Email</span>
            <span className="lead-detail__infobar-value">
              {email}
              {email !== "—" && (
                <button type="button" className="lead-detail__copy-btn" onClick={() => handleCopy("email", email)} aria-label="Copy email address">
                  <CopyIcon />
                </button>
              )}
              {copied === "email" && <span className="lead-detail__copied-tag">Copied</span>}
            </span>
            {email !== "—" && (
              <a href={`mailto:${email}`} className="lead-detail__action-btn lead-detail__action-btn--mail">
                <MailIcon size={13} />
                Send Mail
              </a>
            )}
          </div>
        </div>
      </div>

      {/* ========================================================== INTEGRATION PATH ========================================================== */}
      <IntegrationPathCard
        path={path}
        journeyPaths={journeyPaths}
        failureDetail={latestFailureDetail}
      />

      <DeliveryActions lead={lead} onDone={onLeadChanged} />

      <MoreDetailsCard val={val} lead={lead} onViewHistory={() => setTimelineOffcanvasOpen(true)} />

      {/* ========================================================== CUSTOMER MESSAGE + TIMELINE ========================================================== */}
      <div className="lead-detail__footer-groups">
        <section className="lead-detail__group lead-detail__remarks-card">
          <h3>
            <span className="lead-detail__group-icon">
              <NoteIcon size={15} />
            </span>
            Customer Message
          </h3>
          <p className="lead-detail__remarks-text">
            {val("customer_message") !== "—" ? val("customer_message") : "No message from customer yet."}
          </p>
        </section>

        <section className="lead-detail__group lead-detail__timeline-card">
          <h3>
            <span className="lead-detail__group-icon">
              <ClockIcon size={15} />
            </span>
            Activity Timeline
          </h3>

          <div className="lead-detail__timeline-scroll">
            <ul className="lead-detail__timeline">
              <ActivityTimeline timeline={timeline.slice(-6)} loading={timelineLoading} />
            </ul>
          </div>

          {timeline.length > 0 && (
            <button
              type="button"
              className="lead-detail__timeline-viewfull-btn"
              onClick={() => setTimelineOffcanvasOpen(true)}
            >
              View Full Timeline ({timeline.length})
            </button>
          )}
        </section>
      </div>

      {/* ========================================================== DEALER ACTIVITY ========================================================== */}
      {showDealerActivity && (
        <section className="lead-detail__group lead-detail__timeline-card">
          <h3>
            <span className="lead-detail__group-icon">
              <PhoneIcon size={15} />
            </span>
            Dealer Activity
            {!dealerActivitiesLoading && dealerActivities.activities.length > 0 && ` (${dealerActivities.activities.length})`}
          </h3>
          <div className="lead-detail__timeline-scroll">
            <ul className="lead-detail__timeline">
              <DealerActivityList
                activities={dealerActivities.activities}
                loading={dealerActivitiesLoading}
                followUps={activityFollowUpInfo.byActivity}
              />
            </ul>
          </div>
          {!dealerActivitiesLoading && dealerActivities.activities.length > 0 && (
            <button
              type="button"
              className="lead-detail__timeline-viewfull-btn"
              onClick={() => setActivityModalOpen(true)}
            >
              View Full Activity ({dealerActivities.activities.length})
            </button>
          )}
        </section>
      )}

      {activityModalOpen && (
        <Modal
          width={1100}
          onClose={() => setActivityModalOpen(false)}
          title={
            <span className="dact__modal-title">
              <span className="lead-detail__group-icon">
                <PhoneIcon size={15} />
              </span>
              Dealer Activity
              <span className="dact__modal-sub">
                {lead.customer_name || "Lead"} · {lead.dealer_name || lead.dealer_code || "Dealer"}
              </span>
            </span>
          }
        >
          <DealerActivityPanel
            activities={dealerActivities.activities}
            loading={dealerActivitiesLoading}
            followUps={activityFollowUpInfo.byActivity}
          />
        </Modal>
      )}

      {/* ========================================================== DEALER REMARKS ========================================================== */}
      <section className="lead-detail__group lead-detail__remarks-card">
        <h3>
          <span className="lead-detail__group-icon">
            <PencilIcon size={15} />
          </span>
          Dealer Remarks
        </h3>
        <p className="lead-detail__remarks-text">
          {val("dealer_remarks") !== "—" ? val("dealer_remarks") : "No remarks yet."}
        </p>
      </section>

      <TimelineOffcanvas
        open={timelineOffcanvasOpen}
        onClose={() => setTimelineOffcanvasOpen(false)}
        timeline={timeline}
        loading={timelineLoading}
      />
    </div>
  );
}
