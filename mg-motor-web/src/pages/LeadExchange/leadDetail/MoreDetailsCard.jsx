import { useState } from "react";
import {
  ArrowRight,
  Barcode,
  CalendarCheck,
  CalendarDays,
  CircleX,
  Clock,
  Clock3,
  FileText,
  Globe,
  Megaphone,
  ShieldCheck,
  UserCog,
  Users,
} from "lucide-react";
import mgCarImage from "../../../assets/dashboardimgs/mgcarpng1.png";
import { ConsentTile, DetailTile } from "./detailParts";
import { formatActivityDate, formatBoolean, formatEnquiryOutcome } from "./timelineFormat";

/**
 * MoreDetailsCard.jsx
 * -----------------------------------------------------------------------
 * The More details card: the lead's enquiry, vehicle and consent fields, with
 * a link to the full history.
 */

function MoreDetailsCard({ val, lead, onViewHistory }) {
  // Confirms the dealer CRM actually accepted and created the record for
  // this enquiry (Happy 1). Written once the outbound push succeeds and
  // cleared if reconciliation later finds the dealer no longer has it, so
  // an operator can tell "delivered" apart from "dealer never got this".
  const dealerCrmRecordId = lead.dealer_crm_record_id;

  const [copiedKey, setCopiedKey] = useState(null);
  const copyValue = (key) => (value) => {
    if (!value) return;
    navigator.clipboard?.writeText(String(value));
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1500);
  };
  const isFusion = /fusion/i.test(String(lead.connected_crm || ""));

  return (
    <section className="md-card">
      <header className="md-banner">
        <span className="md-banner__icon" aria-hidden="true">
          <FileText size={26} strokeWidth={2.2} />
        </span>
        <div className="md-banner__text">
          <h3 className="md-banner__title">More Details</h3>
          <p className="md-banner__sub">Lead and activity information</p>
        </div>
        <div className="md-banner__art" aria-hidden="true">
          <span className="md-banner__tagline">Driven by you</span>
          <img src={mgCarImage} alt="" className="md-banner__car" />
        </div>
      </header>

      <div className="md-content">
        <div className="md-section">
          <div className="md-section__head">
            <h4 className="md-section__title">Lead Exchange Activity</h4>
            {onViewHistory && (
              <button type="button" className="md-section__link" onClick={onViewHistory}>
                View Activity History <ArrowRight size={15} strokeWidth={2.2} />
              </button>
            )}
          </div>
          <div className={`md-grid md-grid--${isFusion ? 5 : 4}`}>
            <DetailTile icon={Users} label="Connected CRM" value={val("connected_crm")} />
            <DetailTile icon={CalendarCheck} label="Enquiry Outcome" value={formatEnquiryOutcome(lead.enquiry_outcome)} />
            <DetailTile icon={Clock} label="Test Drive Date" value={formatActivityDate(lead.test_drive_date)} />
            <DetailTile icon={CircleX} label="Closed Date" value={formatActivityDate(lead.closed_date)} />
            {/* Fusion cannot be read back, so this is the word Fusion last sent (Open, Won,
                Delivered, Lost, Prospect Lost). Shown only for leads connected to Fusion. */}
            {isFusion && <DetailTile icon={FileText} label="Fusion current status" value={lead.dealer_crm_status || "Not reported yet"} />}
          </div>
        </div>

        <div className="md-section">
          <div className="md-section__head">
            <h4 className="md-section__title">Record IDs</h4>
          </div>
          <div className="md-grid md-grid--3">
            <DetailTile
              icon={FileText}
              label="CRM Record ID"
              value={val("crm_record_id")}
              mono
              copy
              copied={copiedKey === "crm"}
              onCopy={copyValue("crm")}
            />
            <DetailTile
              icon={UserCog}
              label="Dealer CRM Record ID"
              value={dealerCrmRecordId || "Not yet confirmed by dealer"}
              rawValue={dealerCrmRecordId}
              mono={Boolean(dealerCrmRecordId)}
              tone={dealerCrmRecordId ? "ok" : "pending"}
              copy={Boolean(dealerCrmRecordId)}
              copied={copiedKey === "dealer"}
              onCopy={copyValue("dealer")}
              highlight
            />
            <DetailTile
              icon={FileText}
              label="Enquiry ID"
              value={val("enquiry_id")}
              mono
              copy
              copied={copiedKey === "enquiry"}
              onCopy={copyValue("enquiry")}
            />
          </div>
        </div>

        <div className="md-section">
          <div className="md-section__head">
            <h4 className="md-section__title">Lead Info</h4>
          </div>
          <div className="md-grid md-grid--5">
            <DetailTile icon={Globe} label="Lead Source" value={val("lead_source")} />
            <DetailTile icon={Barcode} label="Postcode" value={val("postcode")} />
            <DetailTile icon={CalendarDays} label="Assigned Date" value={val("assigned_date")} />
            <DetailTile icon={Clock3} label="Last Status Update" value={val("last_status_update")} />
            <DetailTile icon={ArrowRight} label="Next Follow-up" value={val("next_followup_date")} />
          </div>
        </div>

        <div className="md-section">
          <div className="md-section__head">
            <h4 className="md-section__title">Consent</h4>
          </div>
          <div className="md-grid md-grid--2">
            <ConsentTile icon={ShieldCheck} label="Privacy Policy Accepted" value={formatBoolean(lead.accept_privacy_policy)} />
            <ConsentTile icon={Megaphone} label="Marketing Opt-in" value={formatBoolean(lead.receive_marketing_updates)} />
          </div>
        </div>
      </div>
    </section>
  );
}

/* ----------------------------------------------------------------
   Full Timeline Offcanvas
------------------------------------------------------------------ */

export {
  MoreDetailsCard,
};
