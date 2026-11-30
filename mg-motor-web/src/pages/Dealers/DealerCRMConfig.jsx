import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ROUTES } from "../../constants/routes.constants";
import {
  ArrowLeft,
  Plug,
  ShieldCheck,
  ArrowLeftRight,
  ListChecks,
  ScrollText,
  RefreshCw,
  Loader2,
  Lock,
  CheckCircle2,
  ChevronDown,
  AlertTriangle,
  XCircle,
  Clock,
  Hash,
  Globe,
  Pencil,
  Trash2,
  Info,
  Copy,
  Eye,
  EyeOff,
  Store,
  Search as SearchIcon,
  X as ClearIcon,
} from "lucide-react";
import { adminDashboardService } from "../../services/api/adminDashboardService";
import { dealerCrmIntegrationService } from "../../services/api/dealerCrmIntegrationService";
import Table from "../../ui/Table/Table";
import PathBadge from "../../ui/PathBadge/PathBadge";
import Badge from "../../ui/Badge/Badge";
import Dropdown from "../../ui/Dropdown/Dropdown";
import Skeleton from "../../ui/Skeleton/Skeleton";
import { ListSkeleton } from "../../ui/Skeleton/PageSkeletons";
import Pagination from "../../ui/Pagination/Pagination";
import { useAlerts } from "../../ui/Alerts/Alerts";
import CloseButton from "../../ui/CloseButton/CloseButton";
import Modal, { ModalCloseButton } from "../../ui/Modal/Modal";
import { useAuth } from "../../contexts/AuthContext";
import { APP_ROLES } from "../../constants/auth.constants";
import mgLogo from "../../assets/images/mg-logo-single.png";
import "./DealerCRMConfig.css";
import "../../ui/Skeleton/Skeleton.css";

/**
 * DealerCRMConfig.jsx
 * -----------------------------------------------------------------------
 * (unchanged doc comment — see original file)
 */

const AUTH_TYPES = [
  { value: "API_KEY", label: "API Key" },
  { value: "BEARER_TOKEN", label: "Bearer Token" },
  { value: "BASIC_AUTH", label: "Basic Auth" },
  { value: "OAUTH2", label: "OAuth 2.0" },
  { value: "CUSTOM_HEADER", label: "Custom Header" },
];

const HTTP_METHODS = [
  { value: "POST", label: "POST" },
  { value: "PUT", label: "PUT" },
  { value: "PATCH", label: "PATCH" },
];

const OUR_FIELDS = [
  "dealer_code",
  "customer_name",
  "mobile_number",
  "email_address",
  "vehicle_model",
  "lead_source",
  "lead_status",
  "assigned_date",
  "last_status_update",
  "dealer_remarks",
  "crm_record_id",
  "next_followup_date",
  "enquiry_status",
  "nature_of_enquiry",
  "purchase_classification",
  "enquiry_outcome",
  "lead_department",
  "franchise",
  "enquiry_id",
  "customer_message",
  "accept_privacy_policy",
  "receive_marketing_updates",
  "postcode",
  "unit_suite",
  "enquiry_model",
  "enquiry_variant",
  "enquiry_powertrain",
  "chat_transcript",
  "chat_url",
  "vehicle_make",
  "lead_owner_email",
  "dealer_rejected_reason",
  // Computed when a lead is sent, not stored (backend leadMappingService
  // deriveSourceFields). Fusion shows these enum values on its own lists.
  "enquiry_channel",
  "lead_origin",
  // Stored when LEAD_NAME_PARTS=true; until then first_name is the full name.
  "first_name",
  "last_name",
];

const DERIVED_FIELD_LABELS = {
  enquiry_channel: "Enquiry channel: Internet, Phone or Walk In, from Lead Source (enquiry_channel)",
  lead_origin: "Lead origin: always Manufacturer Lead (lead_origin)",
  first_name: "First name, or the full name until name parts are stored (first_name)",
  last_name: "Last name, once name parts are stored (last_name)",
};

function humanizeFieldName(field) {
  return field
    .split("_")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

const OUR_FIELD_OPTIONS = [
  { value: "", label: "Select field…" },
  ...OUR_FIELDS.map((f) => ({ value: f, label: DERIVED_FIELD_LABELS[f] || `${humanizeFieldName(f)} (${f})` })),
];

const CONNECTED_STATUSES = ["ACTIVE", "CONNECTED"];

const CRM_TYPE_LABELS = {
  GENERIC_REST: "Generic REST",
  ZOHO_CRM: "Zoho CRM",
  FUSION_SD: "Fusion SD",
  DEALER_STUDIO: "Dealer Studio",
  AUTOPLAY: "AutoPlay",
};

const PAGE_SIZE_OPTIONS = [5, 10, 25, 50];

const MASKED_CREDENTIAL_PLACEHOLDER = "••••••••••••";

const DEFAULT_FIELD_MAPPINGS = [
  { source_field: "enquiry_id", target_field: "", data_type: "string", required: true },
  { source_field: "customer_name", target_field: "", data_type: "string", required: true },
  { source_field: "mobile_number", target_field: "", data_type: "string", required: true },
  { source_field: "email_address", target_field: "", data_type: "string", required: true },
  { source_field: "postcode", target_field: "", data_type: "string", required: true },
  { source_field: "vehicle_model", target_field: "", data_type: "string", required: true },
  { source_field: "enquiry_variant", target_field: "", data_type: "string", required: false },
  { source_field: "nature_of_enquiry", target_field: "", data_type: "string", required: true },
  { source_field: "lead_source", target_field: "", data_type: "string", required: true },
  { source_field: "dealer_code", target_field: "", data_type: "string", required: true },
  { source_field: "accept_privacy_policy", target_field: "", data_type: "boolean", required: true },
  { source_field: "receive_marketing_updates", target_field: "", data_type: "boolean", required: false },
  { source_field: "lead_status", target_field: "", data_type: "string", required: true },
  { source_field: "enquiry_outcome", target_field: "", data_type: "string", required: false },
  { source_field: "purchase_classification", target_field: "", data_type: "string", required: false },
  { source_field: "last_status_update", target_field: "", data_type: "datetime", required: false },
  { source_field: "next_followup_date", target_field: "", data_type: "datetime", required: false },
  { source_field: "dealer_rejected_reason", target_field: "", data_type: "string", required: false },
];

const DEFAULT_STATUS_MAPPINGS = [
  { source_status: "Not Contacted", target_status: "" },
  { source_status: "Follow-up 1", target_status: "" },
  { source_status: "Follow-up 2", target_status: "" },
  { source_status: "Contacted", target_status: "" },
  { source_status: "Contact in Future", target_status: "" },
  { source_status: "Not Qualified", target_status: "" },
  { source_status: "Dropped", target_status: "" },
  { source_status: "Lost", target_status: "" },
  { source_status: "Attempted to Contact", target_status: "" },
  { source_status: "Junk Lead", target_status: "" },
  { source_status: "Lost Lead", target_status: "" },
  { source_status: "Pre-Qualified", target_status: "" },
];

// Verified against both live Zoho picklists on 23 Sep 2026 and aligned to
// the register. Saving these rows also creates the reverse dealer -> MG rows;
// e.g. Received / Acknowledged maps back to MG Not Contacted.
const AU008_VERIFIED_STATUS_MAPPINGS = [
  { source_status: "Not Contacted", target_status: "Received / Acknowledged" },
  { source_status: "Follow-up 1", target_status: "Follow-up 1 / In progress" },
  { source_status: "Follow-up 2", target_status: "Follow-up 2" },
  { source_status: "Contacted", target_status: "Contacted" },
  { source_status: "Contact in Future", target_status: "Nurture / Future" },
  { source_status: "Not Qualified", target_status: "Not Qualified" },
  { source_status: "Dropped", target_status: "Dropped" },
  { source_status: "Lost", target_status: "Lost (final)" },
  { source_status: "Attempted to Contact", target_status: "Attempted to Contact" },
  { source_status: "Junk Lead", target_status: "Junk Lead" },
  { source_status: "Lost Lead", target_status: "Lost Lead" },
  { source_status: "Pre-Qualified", target_status: "Pre-Qualified" },
];

// Fusion AMS-Pro Lead API (data/lead-api-mg-motors-openapi.yaml). Dotted
// targets are expanded into the nested body by fusionSdAdapter. Fusion only
// displays Enquiry Type, Origin and Source when the value is on the dealer's
// list (Fusion, 13 Oct 2026), so enquiry type comes from the computed
// enquiry_channel (Internet / Phone / Walk In), origin is always
// "Manufacturer Lead", and Source is MG's Nature of Enquiry. Fusion routes by
// the dealer's credentials and needs no dealer code, so campaign is not sent.
// `privacy` is an ignored key that only satisfies MG's mandatory mapping
// (Fusion records digital consent itself). Marketing consent goes to
// marketingOptinEmail (D1 I7). First and last name go separately once the
// backend stores them (LEAD_NAME_PARTS); until then the full name is sent as
// the first name, as before. Mirrored in fusionDerivedFields.test.js.
const FUSION_DEFAULT_FIELD_MAPPINGS = [
  { source_field: "enquiry_id", target_field: "refID", data_type: "string", required: true },
  { source_field: "first_name", target_field: "contact.firstName", data_type: "string", required: false },
  { source_field: "last_name", target_field: "contact.lastName", data_type: "string", required: false },
  { source_field: "mobile_number", target_field: "contact.phone", data_type: "string", required: true },
  { source_field: "email_address", target_field: "contact.email", data_type: "string", required: true },
  { source_field: "postcode", target_field: "contact.areaCode", data_type: "string", required: true },
  { source_field: "vehicle_model", target_field: "requirement.model", data_type: "string", required: true },
  { source_field: "enquiry_channel", target_field: "enquiryType", data_type: "string", required: true },
  { source_field: "lead_origin", target_field: "origin", data_type: "string", required: true },
  { source_field: "nature_of_enquiry", target_field: "leadSource", data_type: "string", required: true },
  { source_field: "accept_privacy_policy", target_field: "privacy", data_type: "boolean", required: true },
  { source_field: "lead_status", target_field: "enquiryStatus", data_type: "string", required: true },
  { source_field: "receive_marketing_updates", target_field: "contact.marketingOptinEmail", data_type: "boolean", required: false },
  { source_field: "dealer_rejected_reason", target_field: "lostReason", data_type: "string", required: false },
];

// Fusion's enquiryStatus accepts Open, Won, Delivered, Lost, Prospect Lost
// (and sends pendingLost, read as Lost).
// MG's D1 workbook map, extended to every MG status (Q1, 13 Oct 2026). Many
// MG statuses go out as one Fusion status, so all but one per Fusion status
// are outbound only; the two-way rows decide what a Fusion status means when
// it comes back. Fusion Won / Delivered have no row: MG is left unchanged.
// Update Pending, Dealer Unavailable, Unattended Alert and PMA Unassigned are
// MG-only and are never sent. Mirrored in the backend's outboundOnlyStatusMappings.test.js.
const FUSION_DEFAULT_STATUS_MAPPINGS = [
  { source_status: "Not Contacted", target_status: "Open" },
  { source_status: "Follow-up 1", target_status: "Open", outbound_only: true },
  { source_status: "Follow-up 2", target_status: "Open", outbound_only: true },
  { source_status: "Attempted to Contact", target_status: "Open", outbound_only: true },
  { source_status: "Contacted", target_status: "Open", outbound_only: true },
  { source_status: "Contact in Future", target_status: "Open", outbound_only: true },
  { source_status: "Pre-Qualified", target_status: "Open", outbound_only: true },
  { source_status: "Finance Intro", target_status: "Open", outbound_only: true },
  { source_status: "Not Qualified", target_status: "Prospect Lost" },
  { source_status: "Dropped", target_status: "Prospect Lost", outbound_only: true },
  { source_status: "Lost", target_status: "Prospect Lost", outbound_only: true },
  { source_status: "Junk Lead", target_status: "Prospect Lost", outbound_only: true },
  { source_status: "Lost Lead", target_status: "Prospect Lost", outbound_only: true },
  // Inbound only: Fusion Lost comes back as MG "Lost", whose stored value
  // is Lost Lead (MG's picklist, 9 Oct 2026; Q26).
  { source_status: "Lost Lead", target_status: "Lost", inbound_only: true },
  // Fusion "pendingLost" is treated as Lost (MG, 30 Nov 2026): Lost Lead,
  // Enquiry Outcome Lost and the lost reason, the same as Fusion Lost.
  { source_status: "Lost Lead", target_status: "pendingLost", inbound_only: true },
];

// Dealer Studio, confirmed mapping (API mapping update, 2 Nov 2026). Dotted
// targets become nested objects when the lead is sent. The department is sent
// as fields.lead_department and also decides `category` together with Nature of
// Enquiry; `provider`, `source` and the consent booleans are set by the backend.
// Make and Chat URL have no MG source field yet, so they are left out until one
// exists. The status row is read for what Dealer Studio sends back and is never
// sent. Mirrored in the backend's dealerStudioMappings.js.
const DEALER_STUDIO_DEFAULT_FIELD_MAPPINGS = [
  { source_field: "first_name", target_field: "first_name", data_type: "string", required: false },
  { source_field: "last_name", target_field: "last_name", data_type: "string", required: false },
  { source_field: "email_address", target_field: "email", data_type: "string", required: true },
  { source_field: "mobile_number", target_field: "mobile", data_type: "string", required: true },
  { source_field: "customer_message", target_field: "message", data_type: "string", required: false },
  { source_field: "nature_of_enquiry", target_field: "category", data_type: "string", required: true },
  { source_field: "postcode", target_field: "address_attributes.postcode", data_type: "string", required: true },
  { source_field: "receive_marketing_updates", target_field: "opt_in", data_type: "boolean", required: false },
  { source_field: "accept_privacy_policy", target_field: "fields.privacy_policy_accepted", data_type: "boolean", required: true },
  { source_field: "lead_department", target_field: "fields.lead_department", data_type: "string", required: true },
  { source_field: "vehicle_make", target_field: "fields.make", data_type: "string", required: false },
  { source_field: "enquiry_model", target_field: "fields.model", data_type: "string", required: false },
  { source_field: "enquiry_variant", target_field: "fields.vehicle_badge", data_type: "string", required: false },
  { source_field: "enquiry_powertrain", target_field: "fields.powertrain", data_type: "string", required: false },
  { source_field: "chat_url", target_field: "fields.chat_url", data_type: "string", required: false },
  { source_field: "chat_transcript", target_field: "chat_transcript", data_type: "array", required: false },
  { source_field: "enquiry_id", target_field: "provider_id", data_type: "string", required: true },
  { source_field: "dealer_code", target_field: "dealer_code", data_type: "string", required: true },
  { source_field: "lead_status", target_field: "status", data_type: "string", required: true },
];

// Dealer Studio owns the enquiry status, so every row is inbound only: the
// webhook's status type comes back as the MG status. converted and delivered
// are left out until MG decides what they mean (they are held for review).
const DEALER_STUDIO_DEFAULT_STATUS_MAPPINGS = [
  { source_status: "Not Contacted", target_status: "new", inbound_only: true },
  { source_status: "Contacted", target_status: "working", inbound_only: true },
  { source_status: "Lost Lead", target_status: "lost", inbound_only: true },
  { source_status: "Not Qualified", target_status: "invalid", inbound_only: true },
];

// AutoPlay (AutoPlay.Api 1.0.0 CreateLeadRequest). Dotted targets become nested
// objects when the lead is sent. uniqueIdentifier (MG's lead id), origin "Api"
// and the dealer's AutoPlay dealer / yard / source / campaign ids are added by
// the backend; Nature of Enquiry decides the campaign (only Test Drive has one
// so far). AutoPlay owns lead progress, so no status is mapped. Mirrored in the
// backend's autoPlayMappings.js.
const AUTOPLAY_DEFAULT_FIELD_MAPPINGS = [
  { source_field: "first_name", target_field: "contact.firstName", data_type: "string", required: false },
  { source_field: "last_name", target_field: "contact.lastName", data_type: "string", required: false },
  { source_field: "email_address", target_field: "contact.email", data_type: "string", required: true },
  { source_field: "mobile_number", target_field: "contact.mobile", data_type: "string", required: true },
  { source_field: "postcode", target_field: "contact.postcode", data_type: "string", required: true },
  { source_field: "receive_marketing_updates", target_field: "contact.optIn", data_type: "boolean", required: false },
  { source_field: "accept_privacy_policy", target_field: "privacyPolicyAccepted", data_type: "boolean", required: true },
  { source_field: "customer_message", target_field: "comments", data_type: "string", required: false },
  { source_field: "enquiry_model", target_field: "vehicle.model", data_type: "string", required: false },
  { source_field: "enquiry_id", target_field: "integrationRef", data_type: "string", required: true },
  { source_field: "nature_of_enquiry", target_field: "campaignId", data_type: "string", required: true },
  { source_field: "lead_status", target_field: "progressName", data_type: "string", required: true },
];

// AutoPlay owns lead progress, so every row is inbound only: AutoPlay's progress
// stage comes back as the MG status. The 13 stages AutoPlay returns for its dealers,
// as in data/autoplayDocs/MG_X_AutoPlay_Field_Status_Mapping.xlsx (sheet 3).
// Mirrored in the backend's autoPlayMappings.js INBOUND_STATUS_PRESET.
const AUTOPLAY_DEFAULT_STATUS_MAPPINGS = [
  { source_status: "Not Contacted", target_status: "Awaiting Action", inbound_only: true },
  { source_status: "Contacted", target_status: "Email Sent", inbound_only: true },
  { source_status: "Contacted", target_status: "Phone Call Made", inbound_only: true },
  { source_status: "Contacted", target_status: "Meet & Qualify", inbound_only: true },
  { source_status: "Contacted", target_status: "Test Drive", inbound_only: true },
  { source_status: "Contacted", target_status: "Trade In Valuation/Appraisal", inbound_only: true },
  { source_status: "Contacted", target_status: "Present Deal", inbound_only: true },
  { source_status: "Contacted", target_status: "Finance", inbound_only: true },
  { source_status: "Contacted", target_status: "Sold", inbound_only: true },
  { source_status: "Contacted", target_status: "Delivered", inbound_only: true },
  { source_status: "Follow-up 1", target_status: "Follow Up/Referral", inbound_only: true },
  { source_status: "Contacted", target_status: "Closed - Won", inbound_only: true },
  { source_status: "Lost Lead", target_status: "Closed - Lost", inbound_only: true },
];

const AUTOPLAY_BASE_URL = "https://api.autoplayauto.com";

const EMPTY_CONFIG = {
  integration_type: "PORTAL",
  crm_type: "GENERIC_REST",
  crm_name: "",
  base_url: "",
  auth_type: "BEARER_TOKEN",
  create_lead_endpoint: "/api/leads",
  update_lead_endpoint: "/api/leads/{externalLeadId}",
  http_method: "POST",
  update_http_method: "PUT",
  oauth_accounts_domain: "",
  webhook_enabled: true,
  status: "NOT_CONFIGURED",
};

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

// push_enabled comes back from the Data Store as a boolean or a "true"/"false"
// string; a dealer that was never switched off has no value and is on.
function isPushOn(value) {
  return !(value === false || value === 0 || String(value).toLowerCase() === "false" || String(value) === "0");
}

function formatQueuedDate(value) {
  if (!value) return "";
  const parsed = new Date(`${String(value).replace(" ", "T").slice(0, 19)}Z`);
  return Number.isNaN(parsed.getTime())
    ? ""
    : parsed.toLocaleString("en-AU", { dateStyle: "medium", timeStyle: "short", timeZone: "Australia/Sydney" });
}

/* ---------- Connection summary (read-only view) ---------- */

function NotSet() {
  return <span className="dcc-sum__notset">Not set</span>;
}

function CopyValue({ text }) {
  const [copied, setCopied] = useState(false);
  if (!text) return <NotSet />;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(String(text));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked: the value is still selectable */
    }
  };
  return (
    <span className="dcc-sum__code-wrap">
      <code className="dcc-sum__code">{text}</code>
      <button type="button" className="dcc-sum__copy" onClick={copy} title={copied ? "Copied" : "Copy"} aria-label="Copy value">
        {copied ? <CheckCircle2 size={13} /> : <Copy size={13} />}
      </button>
    </span>
  );
}

function Encrypted({ saved }) {
  return saved ? (
    <span className="dcc-sum__chip dcc-sum__chip--ok">
      <Lock size={12} /> Encrypted
    </span>
  ) : (
    <span className="dcc-sum__chip dcc-sum__chip--warn">
      <AlertTriangle size={12} /> Not saved
    </span>
  );
}

function Endpoint({ method, path }) {
  if (!path) return <NotSet />;
  const verb = String(method || "POST").toUpperCase();
  return (
    <span className="dcc-sum__code-wrap">
      <span className={`dcc-sum__method dcc-sum__method--${verb.toLowerCase()}`}>{verb}</span>
      <code className="dcc-sum__code">{path}</code>
    </span>
  );
}

function SumRow({ label, children, stack = false }) {
  return (
    <div className={`dcc-sum__row${stack ? " dcc-sum__row--stack" : ""}`}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function SumSection({ icon: Icon, title, children }) {
  return (
    <section className="dcc-sum__card">
      <header className="dcc-sum__card-head">
        <span className="dcc-sum__card-icon">
          <Icon size={15} />
        </span>
        <h5>{title}</h5>
      </header>
      <dl className="dcc-sum__rows">{children}</dl>
    </section>
  );
}

const CRM_LABELS_FULL = {
  GENERIC_REST: "Generic REST API",
  ZOHO_CRM: "Zoho CRM (dealer's own account)",
  FUSION_SD: "Fusion SD",
  DEALER_STUDIO: "Dealer Studio",
  AUTOPLAY: "AutoPlay",
};

const OWN_AUTH_TYPES = ["ZOHO_CRM", "FUSION_SD", "DEALER_STUDIO", "AUTOPLAY"];

/**
 * Read-only view of a saved, connected integration (Connection tab). The Edit
 * button switches to the editable form. Secrets are never shown: only whether
 * one is saved.
 */
function ConnectionSummary({ config, hasStoredCredential, hasWebhookSigningSecret, canEdit, onEdit }) {
  const type = config.crm_type;
  const authLabel = AUTH_TYPES.find((a) => a.value === config.auth_type)?.label;
  const text = (value) => (value === undefined || value === null || value === "" ? <NotSet /> : value);
  return (
    <div className="dcc-sum">
      <div className="dcc-sum__hero">
        <span className="dcc-sum__hero-icon">
          <CheckCircle2 size={20} />
        </span>
        <div className="dcc-sum__hero-text">
          <h4>{CRM_LABELS_FULL[type] || type} connection</h4>
          <p>
            <span className="dcc-sum__dot" /> Saved and connected
            {config.last_tested_at && <span className="dcc-sum__muted"> · last tested {config.last_tested_at}</span>}
          </p>
        </div>
        {canEdit && (
          <button type="button" className="dcc-sum__edit" onClick={onEdit} title="Edit the connection" aria-label="Edit the connection">
            <Pencil size={14} />
            Edit
          </button>
        )}
      </div>

      <div className="dcc-sum__grid">
        <SumSection icon={Plug} title="CRM details">
          <SumRow label="CRM">{CRM_LABELS_FULL[type] || type}</SumRow>
          <SumRow label="CRM name">{text(config.crm_name)}</SumRow>
          <SumRow label="Base URL" stack>
            <CopyValue text={config.base_url} />
          </SumRow>
          {type === "ZOHO_CRM" && (
            <SumRow label="Accounts domain" stack>
              <CopyValue text={config.oauth_accounts_domain} />
            </SumRow>
          )}
          {!OWN_AUTH_TYPES.includes(type) && <SumRow label="Authentication">{text(authLabel)}</SumRow>}
        </SumSection>

        <SumSection icon={Lock} title="Credentials">
          {type === "ZOHO_CRM" && (
            <SumRow label="Client ID, secret, refresh token">
              <Encrypted saved={hasStoredCredential} />
            </SumRow>
          )}
          {type === "FUSION_SD" && (
            <>
              <SumRow label="Access key / Secret key">
                <Encrypted saved={hasStoredCredential} />
              </SumRow>
              <SumRow label="Webhook signing secret">
                <Encrypted saved={hasWebhookSigningSecret} />
              </SumRow>
            </>
          )}
          {type === "DEALER_STUDIO" && (
            <>
              <SumRow label="API key">
                <Encrypted saved={hasStoredCredential} />
              </SumRow>
              <SumRow label="Webhook signing secret">
                <Encrypted saved={hasWebhookSigningSecret} />
              </SumRow>
            </>
          )}
          {type === "AUTOPLAY" && (
            <SumRow label="Client ID / Client Secret">
              <Encrypted saved={hasStoredCredential} />
            </SumRow>
          )}
          {!OWN_AUTH_TYPES.includes(type) && (
            <SumRow label={authLabel || "Credential"}>
              <Encrypted saved={hasStoredCredential} />
            </SumRow>
          )}
        </SumSection>

        {type === "DEALER_STUDIO" && (
          <SumSection icon={Store} title="Dealer Studio account">
            <SumRow label="Dealership slug">
              <CopyValue text={config.dealership_slug} />
            </SumRow>
            <SumRow label="Location ID">
              <CopyValue text={config.dealership_location_id} />
            </SumRow>
          </SumSection>
        )}

        {type === "AUTOPLAY" && (
          <SumSection icon={Store} title="AutoPlay account">
            <SumRow label="Dealer ID">
              <CopyValue text={config.autoplay_dealer_id} />
            </SumRow>
            <SumRow label="Yard ID">
              <CopyValue text={config.autoplay_yard_id} />
            </SumRow>
            <SumRow label="Source ID">
              <CopyValue text={config.autoplay_source_id} />
            </SumRow>
            <SumRow label="Test Drive campaign ID">
              <CopyValue text={config.autoplay_campaign_id} />
            </SumRow>
          </SumSection>
        )}

        <SumSection icon={ArrowLeftRight} title="Lead endpoints">
          <SumRow label="Create lead" stack>
            <Endpoint method={config.http_method} path={config.create_lead_endpoint} />
          </SumRow>
          <SumRow label="Update lead" stack>
            <Endpoint method={config.update_http_method} path={config.update_lead_endpoint} />
          </SumRow>
          <SumRow label="Updates from dealer CRM">
            {config.webhook_enabled ? (
              <span className="dcc-sum__chip dcc-sum__chip--ok">
                <span className="dcc-sum__dot" /> On
              </span>
            ) : (
              <span className="dcc-sum__chip">Off</span>
            )}
          </SumRow>
        </SumSection>
      </div>
    </div>
  );
}

function isDealerConnected(dealer) {
  const rawStatus = dealer.integration_status || dealer.crm_status || dealer.status;
  return CONNECTED_STATUSES.includes(rawStatus);
}

function paginate(rows, page, pageSize) {
  const start = (page - 1) * pageSize;
  return rows.slice(start, start + pageSize);
}

function PaginationBar({ page, pageSize, total, onPageChange, onPageSizeChange, compact = false }) {
  return (
    <Pagination
      compact={compact}
      page={page}
      pageCount={Math.max(1, Math.ceil(total / pageSize))}
      total={total}
      noun="result"
      onPageChange={onPageChange}
      pageSize={pageSize}
      pageSizeOptions={PAGE_SIZE_OPTIONS}
      onPageSizeChange={onPageSizeChange}
    />
  );
}

function LogDetailOffcanvas({ row, onClose }) {
  if (!row) return null;
  const scenario = classifyDealerLog(row);

  return (
    <div className="dealer-crm-config__offcanvas-overlay" onClick={onClose}>
      <div className="dealer-crm-config__offcanvas" onClick={(e) => e.stopPropagation()}>
        <div className="dealer-crm-config__offcanvas-header">
          <h4>Activity Detail</h4>
          <CloseButton onClick={onClose} label="Close details" />
        </div>

        <div className="dealer-crm-config__offcanvas-body">
          <div className="dealer-crm-config__offcanvas-scenario">
            {scenario.special ? (
              <Badge tone={scenario.tone} fixed>
                {scenario.label}
              </Badge>
            ) : (
              <>
                <PathBadge path={scenario.path} number={scenario.number} />
                <p className="dealer-crm-config__offcanvas-scenario-label">{scenario.label}</p>
              </>
            )}
          </div>

          <div className="dealer-crm-config__offcanvas-row">
            <Clock size={14} />
            <span>Time</span>
            <strong>{row.created_at || "—"}</strong>
          </div>
          <div className="dealer-crm-config__offcanvas-row">
            <ArrowLeftRight size={14} />
            <span>Direction</span>
            <strong>{row.direction || "—"}</strong>
          </div>
          <div className="dealer-crm-config__offcanvas-row">
            <Hash size={14} />
            <span>Operation</span>
            <strong>{row.operation || "—"}</strong>
          </div>
          <div className="dealer-crm-config__offcanvas-row">
            <Hash size={14} />
            <span>Zoho Lead</span>
            <strong>{row.zoho_lead_id || "—"}</strong>
          </div>
          <div className="dealer-crm-config__offcanvas-row">
            <Globe size={14} />
            <span>External Lead</span>
            <strong>{row.external_lead_id || "—"}</strong>
          </div>
          <div className="dealer-crm-config__offcanvas-row">
            {row.status === "SUCCESS" ? (
              <CheckCircle2 size={14} />
            ) : row.status === "SKIPPED" ? (
              <AlertTriangle size={14} />
            ) : (
              <XCircle size={14} />
            )}
            <span>Status</span>
            <strong>{row.status || "—"}</strong>
          </div>
          <div className="dealer-crm-config__offcanvas-row">
            <Hash size={14} />
            <span>HTTP Status</span>
            <strong>{row.http_status || "—"}</strong>
          </div>

          {(row.status === "FAILED" || row.status === "SKIPPED") && (
            <div className="dealer-crm-config__offcanvas-error">
              <AlertTriangle size={14} />
              <span>{row.error_message || "Unknown error"}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Chevron step bar colours: the active step is green, a step that is
 * already complete is blue, and everything else stays grey.
 */
function tabStepClass(key, activeTab, completed) {
  if (key === activeTab) return "dealer-crm-config__tab--active";
  return completed[key] ? "dealer-crm-config__tab--info" : "";
}

export default function DealerCRMConfig() {
  const navigate = useNavigate();
  const { showAlert } = useAlerts();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user } = useAuth();
  // View User can open this page and see everything on it (config, field
  // mappings, status mappings, activity log), but every control that saves,
  // connects, tests, renews, or otherwise mutates/triggers an integration
  // action is disabled. Admin/Super Admin behavior is completely unchanged.
  const isViewUser = user?.appRole === APP_ROLES.VIEW_USER;
  const viewOnlyTitle = isViewUser ? "View-only access" : undefined;

  const [dealers, setDealers] = useState([]);
  const [dealersLoading, setDealersLoading] = useState(true);
  const [search, setSearch] = useState("");

  const [selectedDealer, setSelectedDealer] = useState(null);
  const [configLoading, setConfigLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const saveSuccessTimeoutRef = useRef(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState(null);
  const [webhookRegistering, setWebhookRegistering] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushDialog, setPushDialog] = useState(null);
  // "Remove connection" dialog: the code typed to confirm, and whether it's running.
  const [removeDialogOpen, setRemoveDialogOpen] = useState(false);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [pushChoice, setPushChoice] = useState("push");

  const [tab, setTab] = useState("connection");

  const [config, setConfig] = useState(EMPTY_CONFIG);
  const [credentialValue, setCredentialValue] = useState("");
  const [hasStoredCredential, setHasStoredCredential] = useState(false);
  const [editingCredentials, setEditingCredentials] = useState(false);
  // A saved, connected integration opens as a read-only summary; the pencil
  // switches the Connection tab to the editable form.
  const [editingConnection, setEditingConnection] = useState(false);

  const [fieldMappings, setFieldMappings] = useState(DEFAULT_FIELD_MAPPINGS);
  const [statusMappings, setStatusMappings] = useState(DEFAULT_STATUS_MAPPINGS);

  // UI-only: which mapping rows (by current array index) are in edit mode
  // right now. A row is ALSO in edit mode automatically whenever it has
  // no ROWID yet (i.e. it's new/unsaved) — this set only tracks rows the
  // admin has explicitly re-opened via the pencil icon after they were
  // already saved. Cleared back to empty every time a fresh mapping list
  // comes in from the server (initial load or after a successful save),
  // since a freshly-loaded row is by definition saved and not being edited.
  const [editingFieldRows, setEditingFieldRows] = useState(() => new Set());
  const [editingStatusRows, setEditingStatusRows] = useState(() => new Set());

  const [oemStatusOptions, setOemStatusOptions] = useState([]);
  const [picklistRefreshing, setPicklistRefreshing] = useState(false);

  const [logs, setLogs] = useState([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [activeLogDetail, setActiveLogDetail] = useState(null);

  const [oauthClientId, setOauthClientId] = useState("");
  const [oauthClientSecret, setOauthClientSecret] = useState("");
  const [oauthRefreshToken, setOauthRefreshToken] = useState("");
  const [fusionAccessKey, setFusionAccessKey] = useState("");
  const [fusionSecretKey, setFusionSecretKey] = useState("");
  const [fusionSigningSecret, setFusionSigningSecret] = useState("");
  const [autoplayClientId, setAutoplayClientId] = useState("");
  const [autoplayClientSecret, setAutoplayClientSecret] = useState("");
  const [hasWebhookSigningSecret, setHasWebhookSigningSecret] = useState(false);
  // Connection details popup (info icon): loaded on open, secret hidden until shown.
  const [webhookInfo, setWebhookInfo] = useState(null);
  const [webhookInfoOpen, setWebhookInfoOpen] = useState(false);
  const [webhookInfoLoading, setWebhookInfoLoading] = useState(false);
  const [showWebhookSecret, setShowWebhookSecret] = useState(false);

   const savedConfigSnapshotRef = useRef(EMPTY_CONFIG);

  const isConnectionDirty = useMemo(() => {
    const snap = savedConfigSnapshotRef.current;
    return (
      JSON.stringify(config) !== JSON.stringify(snap) ||
      Boolean(credentialValue) ||
      Boolean(oauthClientId) ||
      Boolean(oauthClientSecret) ||
      Boolean(oauthRefreshToken) ||
      Boolean(fusionAccessKey) ||
      Boolean(fusionSecretKey) ||
      Boolean(fusionSigningSecret) ||
      Boolean(autoplayClientId) ||
      Boolean(autoplayClientSecret)
    );
  }, [config, credentialValue, oauthClientId, oauthClientSecret, oauthRefreshToken, fusionAccessKey, fusionSecretKey, fusionSigningSecret, autoplayClientId, autoplayClientSecret]);

  const [expandedDealers, setExpandedDealers] = useState(() => new Set());
  const [dealerPage, setDealerPage] = useState(1);
  const [dealerPageSize, setDealerPageSize] = useState(10);

  const [logsPage, setLogsPage] = useState(1);
  const [logsPageSize, setLogsPageSize] = useState(10);

  useEffect(() => {
    (async () => {
      setDealersLoading(true);
      try {
        const result = await adminDashboardService.listDealers();
        setDealers(result.filter((d) => d.sync_status !== "Removed"));

        const deepLinkCode = searchParams.get("dealerCode");
        if (deepLinkCode) {
          const match = result.find((d) => d.dealer_code === deepLinkCode);
          if (match) {
            setSelectedDealer(match);
            // FIX: deep-linking in used to leave connection status stale
            // (whatever EMPTY_CONFIG/default was) because only the dealer
            // was selected, not its integration loaded — clicking a dealer
            // manually always called this, deep-link never did.
            loadIntegration(match);
          }
        }
      } catch (err) {
        showAlert("error", err?.response?.data?.error || "Couldn't load dealers. Try again.", {
          title: "Load failed",
        });
      } finally {
        setDealersLoading(false);
      }
    })();
    // Runs once on mount (initial dealer list + optional ?dealerCode deep link).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => () => window.clearTimeout(saveSuccessTimeoutRef.current), []);

  const [connFilter, setConnFilter] = useState("all"); // "all" | "connected" | "pending"

  const connCounts = useMemo(() => {
    const connected = dealers.filter(isDealerConnected).length;
    return { all: dealers.length, connected, pending: dealers.length - connected };
  }, [dealers]);

  const filteredDealers = useMemo(() => {
    const term = search.trim().toLowerCase();
    return dealers.filter((d) => {
      if (connFilter === "connected" && !isDealerConnected(d)) return false;
      if (connFilter === "pending" && isDealerConnected(d)) return false;
      if (!term) return true;
      return [d.dealer_name, d.dealer_code, d.email_address, d.region]
        .filter(Boolean)
        .some((f) => f.toLowerCase().includes(term));
    });
  }, [dealers, search, connFilter]);

  useEffect(() => {
    setDealerPage(1);
  }, [search, connFilter]);

  const paginatedDealers = useMemo(
    () => paginate(filteredDealers, dealerPage, dealerPageSize),
    [filteredDealers, dealerPage, dealerPageSize]
  );

  useEffect(() => {
    setLogsPage(1);
  }, [logs]);

  const paginatedLogs = useMemo(() => paginate(logs, logsPage, logsPageSize), [logs, logsPage, logsPageSize]);

  const toggleDealerExpand = (code) => {
    setExpandedDealers((prev) => {
      const next = new Set(prev);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });
  };

  const clearSaveSuccessSoon = () => {
    window.clearTimeout(saveSuccessTimeoutRef.current);
    saveSuccessTimeoutRef.current = window.setTimeout(() => setSaveSuccess(false), 4000);
  };

  const resetCredentialInputs = () => {
    setCredentialValue("");
    setOauthClientId("");
    setOauthClientSecret("");
    setOauthRefreshToken("");
    setFusionAccessKey("");
    setFusionSecretKey("");
    setFusionSigningSecret("");
    setAutoplayClientId("");
    setAutoplayClientSecret("");
    setEditingCredentials(false);
  };


  // The "Push leads" switch. Off: new leads for this dealer stop going out and queue
  // in MG. On: if leads queued meanwhile, ask whether to push them or carry on from now.
  const sendPushChange = async (payload, successMessage) => {
    setPushBusy(true);
    try {
      const result = await dealerCrmIntegrationService.setPush(selectedDealer.dealer_code, payload);
      setConfig((prev) => ({ ...prev, push_enabled: result.push_enabled }));
      setPushDialog(null);
      const failed = result.failed ? ` ${result.failed} could not be sent; they will be retried.` : "";
      const more = result.remaining ? ` ${result.remaining} more are still queued; turn the switch off and on again to send them.` : "";
      showAlert("success", `${successMessage(result)}${failed}${more}`, { title: "Lead push" });
    } catch (err) {
      showAlert("error", err?.response?.data?.error || "Couldn't change lead push. Try again.", { title: "Lead push failed" });
    } finally {
      setPushBusy(false);
    }
  };

  const handlePushToggle = async () => {
    if (!selectedDealer || pushBusy) return;
    if (isPushOn(config.push_enabled)) {
      await sendPushChange(
        { enabled: false },
        () => `Lead push is off for ${selectedDealer.dealer_name}. New leads will wait here until you turn it on.`
      );
      return;
    }
    setPushBusy(true);
    try {
      const queue = await dealerCrmIntegrationService.getPushQueue(selectedDealer.dealer_code);
      setPushBusy(false);
      if (queue?.count > 0) {
        setPushChoice("push");
        setPushDialog(queue);
        return;
      }
    } catch (err) {
      setPushBusy(false);
      showAlert("error", err?.response?.data?.error || "Couldn't check queued leads. Try again.", { title: "Lead push failed" });
      return;
    }
    await sendPushChange(
      { enabled: true },
      () => `Lead push is on for ${selectedDealer.dealer_name}. New leads are sent as they arrive.`
    );
  };

  const confirmPushOn = () => sendPushChange(
    { enabled: true, queued: pushChoice },
    (result) => (pushChoice === "push"
      ? `Lead push is on for ${selectedDealer.dealer_name}. ${result.pushed} queued lead(s) sent.`
      : `Lead push is on for ${selectedDealer.dealer_name}. ${result.skipped} queued lead(s) skipped; only leads from now on are sent.`)
  );

  const openRemoveDialog = () => setRemoveDialogOpen(true);

  // Deletes the dealer's integration (and its mappings and credentials) in the backend,
  // then shows the dealer as Not Connected.
  const confirmRemoveConnection = async () => {
    if (!selectedDealer || removeBusy) return;
    const dealer = selectedDealer;
    setRemoveBusy(true);
    try {
      // The backend wants the code repeated, so a stray request can't delete the wrong dealer.
      await dealerCrmIntegrationService.removeIntegration(dealer.dealer_code, dealer.dealer_code);
      setRemoveDialogOpen(false);
      setDealers((prev) => prev.map((d) => (
        d.dealer_code === dealer.dealer_code ? { ...d, integration_status: null, crm_status: null } : d
      )));
      await loadIntegration(dealer);
      showAlert("success", `The CRM connection for ${dealer.dealer_name} (${dealer.dealer_code}) was removed.`, {
        title: "Connection removed",
      });
    } catch (err) {
      showAlert("error", err?.response?.data?.message || err?.response?.data?.error || "Couldn't remove the connection. Try again.", {
        title: "Remove failed",
      });
    } finally {
      setRemoveBusy(false);
    }
  };

  const loadIntegration = async (dealer) => {
    setConfigLoading(true);
    setTestResult(null);
    setSaveSuccess(false);
    setTab("connection");
    setLogs([]);
    try {
      const result = await dealerCrmIntegrationService.getIntegration(dealer.dealer_code);
      // setConfig({ ...EMPTY_CONFIG, ...(result?.integration || {}) });
      const loaded = { ...EMPTY_CONFIG, ...(result?.integration || {}) };
      setConfig(loaded);
      savedConfigSnapshotRef.current = loaded;
      setHasStoredCredential(Boolean(result?.hasCredential));
      setHasWebhookSigningSecret(Boolean(result?.hasWebhookSigningSecret));
      resetCredentialInputs();
      setEditingConnection(false);

      const mappingsResult = await dealerCrmIntegrationService.getMappings(dealer.dealer_code);
      setFieldMappings(
        mappingsResult?.fieldMappings?.length ? mappingsResult.fieldMappings : DEFAULT_FIELD_MAPPINGS
      );
      setStatusMappings(
        mappingsResult?.statusMappings?.length ? mappingsResult.statusMappings : DEFAULT_STATUS_MAPPINGS
      );
      setEditingFieldRows(new Set());
      setEditingStatusRows(new Set());
      // Quietly preload the activity log so its step can show blue without
      // the user opening the tab first.
      dealerCrmIntegrationService
        .getLogs(dealer.dealer_code)
        .then((logResult) => setLogs(logResult?.logs || []))
        .catch(() => {});
    } catch (err) {
      if (err?.response?.status === 404) {
        setConfig(EMPTY_CONFIG);
        savedConfigSnapshotRef.current = EMPTY_CONFIG;
        setHasStoredCredential(false);
        setHasWebhookSigningSecret(false);
        resetCredentialInputs();
        setFieldMappings(DEFAULT_FIELD_MAPPINGS);
        setStatusMappings(DEFAULT_STATUS_MAPPINGS);
        setEditingFieldRows(new Set());
        setEditingStatusRows(new Set());
      } else {
        showAlert("error", err?.response?.data?.error || "Couldn't load integration config.", {
          title: "Load failed",
        });
      }
    } finally {
      setConfigLoading(false);
    }
  };

  const handleSelectDealer = (dealer) => {
    setSelectedDealer(dealer);
    setSearchParams({ dealerCode: dealer.dealer_code });
    loadIntegration(dealer);
  };

  const handleConfigChange = (key, value) => {
    setSaveSuccess(false);
    setConfig((prev) => {
      if (key === "crm_type" && value === "ZOHO_CRM") {
        return {
          ...prev,
          crm_type: value,
          create_lead_endpoint: "/crm/v8/Leads",
          update_lead_endpoint: "/crm/v8/Leads/{externalLeadId}",
          http_method: "POST",
          update_http_method: "PUT",
        };
      }
      if (key === "crm_type" && value === "AUTOPLAY") {
        // AutoPlay: OAuth client credentials, POST /api/v1/leads, PATCH /api/v1/leads/{id}.
        return {
          ...prev,
          crm_type: value,
          base_url: prev.base_url || AUTOPLAY_BASE_URL,
          create_lead_endpoint: "/api/v1/leads",
          update_lead_endpoint: "/api/v1/leads/{externalLeadId}",
          http_method: "POST",
          update_http_method: "PATCH",
        };
      }
      if (key === "crm_type" && value === "DEALER_STUDIO") {
        // Dealer Studio: Bearer API key, POST /api/v1/leads, PUT /api/v1/leads/{id}.
        return {
          ...prev,
          crm_type: value,
          auth_type: "BEARER_TOKEN",
          create_lead_endpoint: "/api/v1/leads",
          update_lead_endpoint: "/api/v1/leads/{externalLeadId}",
          http_method: "POST",
          update_http_method: "PUT",
        };
      }
      return { ...prev, [key]: value };
    });
  };

  const handleFieldMappingChange = (index, key, value) => {
    setSaveSuccess(false);
    setFieldMappings((prev) => prev.map((m, i) => (i === index ? { ...m, [key]: value } : m)));
  };

  const addFieldMapping = () => {
    setSaveSuccess(false);
    setFieldMappings((prev) => [...prev, { source_field: "", target_field: "", data_type: "string", required: false }]);
  };

  // Index-shift-safe removal: any editing-row index above the removed one
  // needs to shift down by one, and the removed index itself drops out —
  // otherwise deleting a row could leave an unrelated row stuck "open".
  const removeFieldMapping = (index) => {
    setSaveSuccess(false);
    setFieldMappings((prev) => prev.filter((_, i) => i !== index));
    setEditingFieldRows((prev) => {
      const next = new Set();
      prev.forEach((i) => {
        if (i < index) next.add(i);
        else if (i > index) next.add(i - 1);
      });
      return next;
    });
  };

  const startEditingFieldMapping = (index) => {
    setEditingFieldRows((prev) => new Set(prev).add(index));
  };

  const handleStatusMappingChange = (index, key, value) => {
    setSaveSuccess(false);
    setStatusMappings((prev) => prev.map((m, i) => (i === index ? { ...m, [key]: value } : m)));
  };

  // A row is two-way, inbound only or outbound only, never both flags.
  const handleStatusMappingDirection = (index, key, checked) => {
    setSaveSuccess(false);
    setStatusMappings((prev) =>
      prev.map((m, i) =>
        i === index
          ? { ...m, inbound_only: key === "inbound_only" && checked, outbound_only: key === "outbound_only" && checked }
          : m
      )
    );
  };

  const addStatusMapping = () => {
    setSaveSuccess(false);
    setStatusMappings((prev) => [...prev, { source_status: "", target_status: "" }]);
  };

  const applyVerifiedAu008StatusMap = () => {
    setSaveSuccess(false);
    // Deliberately drop ROWIDs: the backend safely upserts these canonical
    // pairs first, then removes the old reversed/duplicate AU008 rows.
    setStatusMappings(AU008_VERIFIED_STATUS_MAPPINGS.map((mapping) => ({ ...mapping })));
    setEditingStatusRows(new Set());
  };

  // ROWIDs are dropped on purpose (same as the AU008 map): the backend
  // inserts the new set first, then deletes the stale rows.
  const applyFusionDefaultFieldMap = () => {
    setSaveSuccess(false);
    setFieldMappings(FUSION_DEFAULT_FIELD_MAPPINGS.map((mapping) => ({ ...mapping })));
    setEditingFieldRows(new Set());
  };

  const applyFusionDefaultStatusMap = () => {
    setSaveSuccess(false);
    setStatusMappings(FUSION_DEFAULT_STATUS_MAPPINGS.map((mapping) => ({ ...mapping })));
    setEditingStatusRows(new Set());
  };

  const applyDealerStudioDefaultFieldMap = () => {
    setSaveSuccess(false);
    setFieldMappings(DEALER_STUDIO_DEFAULT_FIELD_MAPPINGS.map((mapping) => ({ ...mapping })));
    setEditingFieldRows(new Set());
  };

  const applyAutoPlayDefaultFieldMap = () => {
    setSaveSuccess(false);
    setFieldMappings(AUTOPLAY_DEFAULT_FIELD_MAPPINGS.map((mapping) => ({ ...mapping })));
    setEditingFieldRows(new Set());
  };

  const applyAutoPlayDefaultStatusMap = () => {
    setSaveSuccess(false);
    setStatusMappings(AUTOPLAY_DEFAULT_STATUS_MAPPINGS.map((mapping) => ({ ...mapping })));
    setEditingStatusRows(new Set());
  };

  const applyDealerStudioDefaultStatusMap = () => {
    setSaveSuccess(false);
    setStatusMappings(DEALER_STUDIO_DEFAULT_STATUS_MAPPINGS.map((mapping) => ({ ...mapping })));
    setEditingStatusRows(new Set());
  };

  const removeStatusMapping = (index) => {
    setSaveSuccess(false);
    setStatusMappings((prev) => prev.filter((_, i) => i !== index));
    setEditingStatusRows((prev) => {
      const next = new Set();
      prev.forEach((i) => {
        if (i < index) next.add(i);
        else if (i > index) next.add(i - 1);
      });
      return next;
    });
  };

  const startEditingStatusMapping = (index) => {
    setEditingStatusRows((prev) => new Set(prev).add(index));
  };

  const loadStatusPicklist = async () => {
    try {
      const result = await dealerCrmIntegrationService.getStatusPicklist();
      // MG's label can differ from the value stored (e.g. "Lost" stores
      // Lost Lead), so both are shown when they differ.
      setOemStatusOptions(
        (result?.values || []).map((v) => ({
          value: v.value,
          label: v.display_label && v.display_label !== v.value ? `${v.display_label} (${v.value})` : v.value,
        }))
      );
    } catch (err) {
      showAlert("error", "Couldn't load OEM status list.", { title: "Load failed" });
    }
  };

  const handleRefreshStatusPicklist = async () => {
    setPicklistRefreshing(true);
    try {
      const result = await dealerCrmIntegrationService.refreshStatusPicklist();
      showAlert("success", `Refreshed ${result.count} statuses from CRM.`, { title: "Picklist refreshed" });
      await loadStatusPicklist();
    } catch (err) {
      showAlert("error", err?.response?.data?.error || "Refresh failed.", { title: "Refresh failed" });
    } finally {
      setPicklistRefreshing(false);
    }
  };

  const openWebhookInfo = async () => {
    if (!selectedDealer) return;
    setWebhookInfo(null);
    setShowWebhookSecret(false);
    setWebhookInfoOpen(true);
    setWebhookInfoLoading(true);
    try {
      setWebhookInfo(await dealerCrmIntegrationService.getWebhookInfo(selectedDealer.dealer_code));
    } catch (err) {
      setWebhookInfoOpen(false);
      showAlert("error", err?.response?.data?.error || "Couldn't load the connection details.", { title: "Connection details" });
    } finally {
      setWebhookInfoLoading(false);
    }
  };

  const closeWebhookInfo = () => {
    setWebhookInfoOpen(false);
    setWebhookInfo(null);
    setShowWebhookSecret(false);
  };

  const copyText = async (text, label) => {
    try {
      await navigator.clipboard.writeText(text);
      showAlert("success", `${label} copied.`, { title: "Copied" });
    } catch {
      showAlert("error", "Couldn't copy. Select the text and copy it manually.", { title: "Copy failed" });
    }
  };

  // Leave edit mode without saving: back to the saved settings and the summary.
  const cancelConnectionEdit = () => {
    setConfig(savedConfigSnapshotRef.current);
    resetCredentialInputs();
    setTestResult(null);
    setEditingConnection(false);
  };

  const handleSaveConnection = async () => {
    if (!selectedDealer) return;
    setSaving(true);
    try {
      await dealerCrmIntegrationService.saveIntegration(selectedDealer.dealer_code, {
        ...config,
        credential: credentialValue || undefined,
        oauth_client_id: oauthClientId || undefined,
        oauth_client_secret: oauthClientSecret || undefined,
        oauth_refresh_token: oauthRefreshToken || undefined,
        fusion_access_key: fusionAccessKey || undefined,
        fusion_secret_key: fusionSecretKey || undefined,
        fusion_webhook_signing_secret: fusionSigningSecret.trim() || undefined,
        webhook_signing_secret: fusionSigningSecret.trim() || undefined,
        autoplay_client_id: autoplayClientId.trim() || undefined,
        autoplay_client_secret: autoplayClientSecret.trim() || undefined,
      });

      showAlert("success", `Saved connection settings for ${selectedDealer.dealer_name}.`, {
        title: "Configuration saved",
      });
      savedConfigSnapshotRef.current = config;
      setSaveSuccess(true);
      clearSaveSuccessSoon();
      resetCredentialInputs();
      setEditingConnection(false);
      await loadIntegration(selectedDealer);
      setSaveSuccess(true);
      clearSaveSuccessSoon();
    } catch (err) {
      const response = err?.response?.data;
      const fieldLabels = {
        base_url: "Base URL",
        fusion_webhook_signing_secret: "Webhook signing secret",
        webhook_signing_secret: "Webhook signing secret",
        autoplay_dealer_id: "AutoPlay dealer ID",
        autoplay_yard_id: "AutoPlay yard ID",
        autoplay_source_id: "AutoPlay source ID",
        autoplay_campaign_id: "AutoPlay Test Drive campaign ID",
      };
      const message = fieldLabels[response?.field] && response?.message
        ? `${fieldLabels[response.field]}: ${response.message}`
        : response?.error || "Couldn't save the configuration. Try again.";
      showAlert("error", message, {
        title: "Save failed",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleSaveMappings = async () => {
    if (!selectedDealer) return;
    setSaving(true);
    try {
      await dealerCrmIntegrationService.saveMappings(selectedDealer.dealer_code, {
        fieldMappings,
        statusMappings,
      });

      showAlert("success", `Saved mapping settings for ${selectedDealer.dealer_name}.`, {
        title: "Mappings saved",
      });
      setSaveSuccess(true);
      clearSaveSuccessSoon();

      const mappingsResult = await dealerCrmIntegrationService.getMappings(selectedDealer.dealer_code);
      setFieldMappings(
        mappingsResult?.fieldMappings?.length ? mappingsResult.fieldMappings : DEFAULT_FIELD_MAPPINGS
      );
      setStatusMappings(
        mappingsResult?.statusMappings?.length ? mappingsResult.statusMappings : DEFAULT_STATUS_MAPPINGS
      );
      // Every row just came back fresh from the server — none of them
      // should stay pinned open in edit mode.
      setEditingFieldRows(new Set());
      setEditingStatusRows(new Set());
      setSaveSuccess(true);
      clearSaveSuccessSoon();
    } catch (err) {
      const response = err?.response?.data;
      const missing = Array.isArray(response?.missingFields) ? response.missingFields.join(", ") : "";
      let message = response?.error || "Couldn't save the mapping. Try again.";
      if (missing) message = `Map every mandatory field before saving. Missing: ${missing}`;
      if (response?.error === "STATUS_MAPPING_INVALID_SOURCE") {
        message = `“${response.value}” is not a current MG Lead Status.`;
      }
      if (response?.error === "STATUS_MAPPING_OEM_ONLY") {
        message = `“${response.value}” is an MG-only workflow status and must not be mapped to a dealer value.`;
      }
      if (response?.error === "STATUS_MAPPING_AMBIGUOUS") {
        message = `“${response.value}” has an ambiguous two-way status mapping. Keep exactly one two-way row for it, and mark the others Outbound only or Inbound only.`;
      }
      if (response?.error === "FIELD_MAPPING_AMBIGUOUS") {
        message = `Each MG and dealer field may appear only once. Check ${response.sourceField || "the source field"} and ${response.targetField || "the target field"}.`;
      }
      if (response?.error === "FIELD_MAPPING_INVALID" && response?.targetField) {
        message = response.reason === "PARENT_AND_CHILD"
          ? `“${response.targetField}” and “${response.conflictsWith}” can't both be dealer fields: one contains the other.`
          : `“${response.targetField}” is not a valid dealer field name.`;
      }
      showAlert("error", message, {
        title: "Save failed",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleTestConnection = async () => {
    if (!selectedDealer) return;
    setTesting(true);
    setTestResult(null);
    try {
      const result = await dealerCrmIntegrationService.testConnection(selectedDealer.dealer_code);
      setTestResult({ ok: true, ...result });
      showAlert("success", "Connection successful.", { title: "Test connection" });
      await loadIntegration(selectedDealer);
    } catch (err) {
      const message = err?.response?.data?.error || "Connection failed.";
      setTestResult({ ok: false, message, httpStatus: err?.response?.data?.httpStatus });
      showAlert("error", message, { title: "Test connection failed" });
    } finally {
      setTesting(false);
    }
  };

  const handleRegisterWebhook = async () => {
    if (!selectedDealer) return;
    setWebhookRegistering(true);
    try {
      const result = await dealerCrmIntegrationService.registerWebhook(selectedDealer.dealer_code);
      const expiresAt = result?.result?.expiresAt;
      showAlert(
        "success",
        expiresAt ? `Dealer webhook renewed until ${expiresAt}.` : "Dealer webhook renewed successfully.",
        { title: "Webhook renewed" }
      );
    } catch (err) {
      showAlert(
        "error",
        err?.response?.data?.message || err?.response?.data?.error || "Webhook registration failed.",
        { title: "Webhook renewal failed" }
      );
    } finally {
      setWebhookRegistering(false);
    }
  };

  const loadLogs = async () => {
    if (!selectedDealer) return;
    setLogsLoading(true);
    try {
      const result = await dealerCrmIntegrationService.getLogs(selectedDealer.dealer_code);
      setLogs(result?.logs || []);
    } catch (err) {
      showAlert("error", err?.response?.data?.error || "Couldn't load integration logs.", {
        title: "Load failed",
      });
    } finally {
      setLogsLoading(false);
    }
  };

  const handleTabChange = (nextTab) => {
    setTab(nextTab);
    if (nextTab === "logs") loadLogs();
    if (nextTab === "status") loadStatusPicklist();
  };

  const handleRetrySync = async (log) => {
    try {
      await dealerCrmIntegrationService.retrySync(selectedDealer.dealer_code, log.zoho_lead_id);
      showAlert("success", "Retry queued.", { title: "Retry sync" });
      await loadLogs();
    } catch (err) {
      showAlert("error", err?.response?.data?.error || "Retry failed.", { title: "Retry sync failed" });
    }
  };

  const logColumns = [
    {
      key: "scenario",
      label: "Scenario",
      render: (row) => {
        const scenario = classifyDealerLog(row);
        if (scenario.special) {
          return (
            <Badge tone={scenario.tone} fixed>
              {scenario.label}
            </Badge>
          );
        }
        return (
          <div className="dealer-crm-config__scenario-cell">
            <PathBadge path={scenario.path} number={scenario.number} />
            <span className="dealer-crm-config__scenario-desc">{scenario.label}</span>
          </div>
        );
      },
    },
    { key: "created_at", label: "Time" },
    { key: "direction", label: "Direction" },
    { key: "operation", label: "Operation" },
    { key: "zoho_lead_id", label: "Zoho Lead" },
    { key: "external_lead_id", label: "External Lead", render: (row) => row.external_lead_id || "—" },
    { key: "status", label: "Status", render: (row) => logStatusBadge(row.status) },
    { key: "http_status", label: "HTTP" },
    {
      key: "error_message",
      label: "Error",
      render: (row) =>
        row.status === "FAILED" ? (
          <div className="dealer-crm-config__log-error">
            <span className="dealer-crm-config__error-chip">
              <AlertTriangle size={12} />
              {row.error_message || "Unknown error"}
            </span>
            <button
              type="button"
              className="dealer-crm-config__retry-link"
              onClick={(e) => {
                e.stopPropagation();
                handleRetrySync(row);
              }}
              disabled={isViewUser}
              title={viewOnlyTitle}
            >
              Retry
            </button>
          </div>
        ) : row.status === "SKIPPED" ? (
          // Not retryable from here: the dealer refuses until it changes its own setting.
          <div className="dealer-crm-config__log-error">
            <span className="dealer-crm-config__error-chip">
              <AlertTriangle size={12} />
              {row.error_message || "Not applied"}
            </span>
          </div>
        ) : (
          <span className="dealer-crm-config__muted">—</span>
        ),
    },
  ];

  const isExternalCrm = config.integration_type === "EXTERNAL_CRM";
  const isZohoCrm = config.crm_type === "ZOHO_CRM";
  const isFusionSd = config.crm_type === "FUSION_SD";
  const isDealerStudio = config.crm_type === "DEALER_STUDIO";
  const isAutoPlay = config.crm_type === "AUTOPLAY";
  // Saved + connected + nothing changed: show the read-only summary.
  const showConnectionSummary =
    config.integration_type === "EXTERNAL_CRM" &&
    CONNECTED_STATUSES.includes(config.status) &&
    Boolean(config.ROWID) &&
    !editingConnection &&
    !isConnectionDirty;
  const isConnectionVerified = isExternalCrm && CONNECTED_STATUSES.includes(config.status);
  const mappingsLocked = isExternalCrm && !isConnectionVerified;
  const isTopConnected = CONNECTED_STATUSES.includes(config.status);

  const stepCompleted = {
    connection: isTopConnected,
    fields:
      fieldMappings.length > 0 &&
      fieldMappings.every((m) => !m.required || String(m.target_field || "").trim() !== ""),
    status:
      statusMappings.length > 0 &&
      statusMappings.every((m) => String(m.target_status || "").trim() !== ""),
    logs: logs.length > 0,
  };

  const showMaskedCredentials = hasStoredCredential && !editingCredentials;

  const genericCredentialLabel = () => {
    switch (config.auth_type) {
      case "API_KEY":
        return "API Key";
      case "BEARER_TOKEN":
        return isDealerStudio ? "API Key" : "Bearer Token";
      case "BASIC_AUTH":
        return "Password";
      case "OAUTH2":
        return "Client Secret";
      case "CUSTOM_HEADER":
        return "Header Value";
      default:
        return "Credential";
    }
  };

  const saveButtonContent = (defaultLabel) => {
    if (saving) return "Saving…";
    if (saveSuccess)
      return (
        <>
          <CheckCircle2 size={14} /> Saved
        </>
      );
    return defaultLabel;
  };

  // A saved field-mapping row is one the server already has (has a
  // ROWID) with both sides filled in, and that the admin hasn't
  // re-opened via the pencil icon. Anything else renders as editable —
  // covers brand-new rows (no ROWID yet) and rows currently being edited.
  const isFieldRowSaved = (mapping, index) =>
    Boolean(mapping.ROWID) &&
    Boolean(mapping.source_field) &&
    Boolean(mapping.target_field) &&
    !editingFieldRows.has(index);

  // An inbound-only row comes back from the server with reverse_ROWID but no ROWID
  // (only the dealer-to-MG row exists), and is just as saved.
  const isStatusRowSaved = (mapping, index) =>
    Boolean(mapping.ROWID || mapping.reverse_ROWID) &&
    Boolean(mapping.source_status) &&
    Boolean(mapping.target_status) &&
    !editingStatusRows.has(index);

  const ourFieldLabel = (value) => OUR_FIELD_OPTIONS.find((o) => o.value === value)?.label || humanizeFieldName(value);
  // A mapped MG status that is no longer in MG's list (e.g. the older Dropped
  // and Lost values) is still shown, and marked, instead of looking empty.
  const legacyStatusLabel = (value) => `${value} (not in MG's list)`;
  const ourStatusLabel = (value) =>
    oemStatusOptions.find((o) => o.value === value)?.label ||
    (value && oemStatusOptions.length ? legacyStatusLabel(value) : value) ||
    "—";
  const statusOptionsFor = (value) =>
    value && oemStatusOptions.length && !oemStatusOptions.some((o) => o.value === value)
      ? [...oemStatusOptions, { value, label: legacyStatusLabel(value) }]
      : oemStatusOptions;

  return (
    <div className="dealer-crm-config">
      {pushDialog && selectedDealer && (
        <Modal title={`Turn on lead push for ${selectedDealer.dealer_name}`} onClose={() => !pushBusy && setPushDialog(null)} width={520}>
          <p className="dealer-crm-config__push-intro">
            <strong>{pushDialog.count}</strong> new {pushDialog.count === 1 ? "lead" : "leads"} came in while push was off
            {formatQueuedDate(pushDialog.oldest_created_at) ? ` (the oldest on ${formatQueuedDate(pushDialog.oldest_created_at)})` : ""}.
            What should happen to {pushDialog.count === 1 ? "it" : "them"}?
          </p>
          <label className={`dealer-crm-config__push-option ${pushChoice === "push" ? "dealer-crm-config__push-option--on" : ""}`}>
            <input type="radio" name="push-choice" checked={pushChoice === "push"} onChange={() => setPushChoice("push")} />
            <span>
              <strong>Push {pushDialog.count === 1 ? "this lead" : `these ${pushDialog.count} leads`} now</strong>
              <small>Send the queued leads to the dealer's CRM, then continue with new leads.</small>
            </span>
          </label>
          <label className={`dealer-crm-config__push-option ${pushChoice === "skip" ? "dealer-crm-config__push-option--on" : ""}`}>
            <input type="radio" name="push-choice" checked={pushChoice === "skip"} onChange={() => setPushChoice("skip")} />
            <span>
              <strong>Don't push {pushDialog.count === 1 ? "it" : "them"}, start from now</strong>
              <small>The queued leads are never sent. Only leads created from this moment onward go out.</small>
            </span>
          </label>
          {pushDialog.sample?.length > 0 && (
            <p className="dealer-crm-config__push-sample">
              Queued: {pushDialog.sample.map((lead) => lead.customer_name || lead.crm_record_id).join(", ")}
              {pushDialog.count > pushDialog.sample.length ? `, and ${pushDialog.count - pushDialog.sample.length} more` : ""}
            </p>
          )}
          <div className="dealer-crm-config__push-actions">
            <button type="button" className="dealer-crm-config__button--outline" disabled={pushBusy} onClick={() => setPushDialog(null)}>
              Cancel
            </button>
            <button type="button" className="dealer-crm-config__button--primary" disabled={pushBusy} onClick={confirmPushOn}>
              {pushBusy ? "Working..." : "Turn on"}
            </button>
          </div>
        </Modal>
      )}
      {webhookInfoOpen && selectedDealer && (
        <Modal title="Connection details" onClose={closeWebhookInfo} width={600}>
          {webhookInfoLoading || !webhookInfo ? (
            <p className="dealer-crm-config__push-intro">
              <Loader2 size={14} className="spin" /> Loading...
            </p>
          ) : (
            <div className="dealer-crm-config__info-grid">
              <div className="dealer-crm-config__info-label">Dealer</div>
              <div className="dealer-crm-config__info-value">
                <strong>{webhookInfo.dealerName || selectedDealer.dealer_name}</strong> ({webhookInfo.dealerCode})
              </div>

              <div className="dealer-crm-config__info-label">CRM</div>
              <div className="dealer-crm-config__info-value">
                {webhookInfo.crmLabel}
                {webhookInfo.status && <span className="dealer-crm-config__info-muted"> · {webhookInfo.status}</span>}
              </div>

              <div className="dealer-crm-config__info-label">Webhook URL</div>
              <div className="dealer-crm-config__info-value">
                {webhookInfo.webhookUrl ? (
                  <div className="dealer-crm-config__info-copy">
                    <code>{webhookInfo.webhookUrl}</code>
                    <button
                      type="button"
                      className="dealer-crm-config__info-button"
                      onClick={() => copyText(webhookInfo.webhookUrl, "Webhook URL")}
                      title="Copy webhook URL"
                      aria-label="Copy webhook URL"
                    >
                      <Copy size={14} />
                    </button>
                  </div>
                ) : (
                  <span className="dealer-crm-config__info-muted">Not available: PUBLIC_FUNCTION_BASE_URL is not set.</span>
                )}
                <span className="dealer-crm-config__info-muted">Method: {webhookInfo.method}</span>
              </div>

              <div className="dealer-crm-config__info-label">Auth header</div>
              <div className="dealer-crm-config__info-value">
                <code>{webhookInfo.header}</code>
              </div>

              <div className="dealer-crm-config__info-label">Webhook secret</div>
              <div className="dealer-crm-config__info-value">
                {webhookInfo.secret ? (
                  <div className="dealer-crm-config__info-copy">
                    <code>{showWebhookSecret ? webhookInfo.secret : "•".repeat(24)}</code>
                    <button
                      type="button"
                      className="dealer-crm-config__info-button"
                      onClick={() => setShowWebhookSecret((v) => !v)}
                      title={showWebhookSecret ? "Hide secret" : "Show secret"}
                      aria-label={showWebhookSecret ? "Hide secret" : "Show secret"}
                    >
                      {showWebhookSecret ? <EyeOff size={14} /> : <Eye size={14} />}
                    </button>
                    <button
                      type="button"
                      className="dealer-crm-config__info-button"
                      onClick={() => copyText(webhookInfo.secret, "Webhook secret")}
                      title="Copy webhook secret"
                      aria-label="Copy webhook secret"
                    >
                      <Copy size={14} />
                    </button>
                  </div>
                ) : (
                  <span className="dealer-crm-config__info-muted">No shared secret set.</span>
                )}
                {webhookInfo.secretName && <span className="dealer-crm-config__info-muted">Source: {webhookInfo.secretName}</span>}
                {webhookInfo.secret && !webhookInfo.enforced && (
                  <span className="dealer-crm-config__info-warning">
                    <AlertTriangle size={13} /> Not enforced for this dealer right now.
                  </span>
                )}
              </div>

              {webhookInfo.note && <p className="dealer-crm-config__info-note">{webhookInfo.note}</p>}
              <p className="dealer-crm-config__info-note">
                Share the secret with the dealer's CRM provider only through a secure channel (a one-time secret link), never by email.
              </p>
            </div>
          )}
          <div className="dealer-crm-config__push-actions">
            <ModalCloseButton className="dealer-crm-config__button--outline">Close</ModalCloseButton>
          </div>
        </Modal>
      )}
      {removeDialogOpen && selectedDealer && (
        <Modal
          title={`Delete the CRM connection for ${selectedDealer.dealer_name}?`}
          onClose={() => !removeBusy && setRemoveDialogOpen(false)}
          width={520}
        >
          <p className="dealer-crm-config__push-intro">
            This deletes the {CRM_TYPE_LABELS[config.crm_type] || "CRM"} connection for{" "}
            <strong>{selectedDealer.dealer_name} ({selectedDealer.dealer_code})</strong>, including its field mappings,
            status mappings and saved credentials. The dealer goes back to <strong>Not Connected</strong>. It can't be undone.
          </p>
          <p className="dealer-crm-config__push-intro">
            The activity log is kept. A dealer that has already been sent leads can't be removed; turn "Push leads" off instead.
          </p>
          <div className="dealer-crm-config__push-actions">
            <button type="button" className="dealer-crm-config__button--outline" disabled={removeBusy} onClick={() => setRemoveDialogOpen(false)}>
              Cancel
            </button>
            <button
              type="button"
              className="dealer-crm-config__button--danger"
              disabled={removeBusy}
              onClick={confirmRemoveConnection}
            >
              <Trash2 size={14} />
              {removeBusy ? "Deleting..." : "Delete"}
            </button>
          </div>
        </Modal>
      )}
      <button type="button" className="dealer-crm-config__back" onClick={() => navigate(ROUTES.SETTINGS)}>
        <ArrowLeft size={15} />
        Back to Settings
      </button>
      <div className="dealer-crm-config__layout">
        {/* ---------- Left: dealer picker ---------- */}
               <div className="dealer-crm-config__panel dealer-crm-config__panel--list">
          <div className="dealer-crm-config__panel-header">
            <img src={mgLogo} alt="MG Motor" className="dealer-crm-config__brand-logo" />
            <h3>Our Dealers</h3>
            <span className="dealer-crm-config__count">{dealersLoading ? <Skeleton width={14} height={10} radius="var(--radius-full)" /> : connCounts.all}</span>
          </div>

          <div className="dealer-crm-config__search">
            <SearchIcon size={15} className="dealer-crm-config__search-icon" aria-hidden="true" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by name, code, or region…"
              aria-label="Search dealers"
            />
            {search && (
              <button
                type="button"
                className="dealer-crm-config__search-clear"
                aria-label="Clear search"
                onClick={() => setSearch("")}
              >
                <ClearIcon size={14} />
              </button>
            )}
          </div>

          <div className="dealer-crm-config__filters" role="group" aria-label="Filter by connection">
            {[
              ["all", "All"],
              ["connected", "Connected"],
              ["pending", "Not connected"],
            ].map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`dealer-crm-config__chip${connFilter === key ? " dealer-crm-config__chip--active" : ""}`}
                onClick={() => setConnFilter(key)}
                aria-pressed={connFilter === key}
              >
                {label}
                <span>{dealersLoading ? <Skeleton width={14} height={10} radius="var(--radius-full)" /> : connCounts[key]}</span>
              </button>
            ))}
          </div>

          {dealersLoading ? (
            <div className="dealer-crm-config__dealer-list-scroll">
              {/* Same shape as a dealer row: icon, name + code, status pill. */}
              <ListSkeleton rows={6} />
            </div>
          ) : (
            <>
              <div className="dealer-crm-config__dealer-list-scroll">
                {paginatedDealers.length === 0 ? (
                  <p className="dealer-crm-config__empty-list">No dealers found</p>
                ) : (
                  paginatedDealers.map((dealer) => {
                    const isSelected = dealer.dealer_code === selectedDealer?.dealer_code;
                    const isExpanded = expandedDealers.has(dealer.dealer_code);
                    const connected = isDealerConnected(dealer);
                    return (
                      <div
                        key={dealer.dealer_code}
                        className={`dealer-crm-config__dealer-card ${
                          connected
                            ? "dealer-crm-config__dealer-card--connected"
                            : "dealer-crm-config__dealer-card--pending"
                        } ${isSelected ? "dealer-crm-config__dealer-card--selected" : ""}`}
                      >
                        <button
                          type="button"
                          className="dealer-crm-config__dealer-row"
                          onClick={() => handleSelectDealer(dealer)}
                        >
                          <div className="dealer-crm-config__dealer-logo-wrap">
                            <img src={mgLogo} alt="" className="dealer-crm-config__dealer-logo" />
                            {/* NEW: tick badge on the logo itself, visible
                                without expanding the card — the border/bg
                                tint already signals connected state at a
                                glance, this adds an explicit icon too. */}
                            {connected && (
                              <span className="dealer-crm-config__dealer-connected-tick" aria-label="Connected">
                                <CheckCircle2 size={12} strokeWidth={2.5} />
                              </span>
                            )}
                          </div>
                          <div className="dealer-crm-config__dealer-info">
                            <span className="dealer-crm-config__dealer-name">{dealer.dealer_name}</span>
                            <span className="dealer-crm-config__dealer-code">{dealer.dealer_code}</span>
                          </div>
                          <span
                            role="button"
                            tabIndex={0}
                            aria-label={isExpanded ? "Collapse dealer details" : "Expand dealer details"}
                            className={`dealer-crm-config__chevron ${
                              isExpanded ? "dealer-crm-config__chevron--open" : ""
                            }`}
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleDealerExpand(dealer.dealer_code);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.stopPropagation();
                                e.preventDefault();
                                toggleDealerExpand(dealer.dealer_code);
                              }
                            }}
                          >
                            <ChevronDown size={16} />
                          </span>
                        </button>

                        {isExpanded && (
                          <div className="dealer-crm-config__dealer-expand">
                            {connected && (
                              <Badge tone="active" fixed>
                                Connected
                              </Badge>
                            )}
                            <Badge tone="info" fixed>
                              {dealer.region || "—"}
                            </Badge>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>

              <PaginationBar
                compact
                page={dealerPage}
                pageSize={dealerPageSize}
                total={filteredDealers.length}
                onPageChange={setDealerPage}
                onPageSizeChange={(size) => {
                  setDealerPageSize(size);
                  setDealerPage(1);
                }}
              />
            </>
          )}
        </div>

        {/* ---------- Right: integration config ---------- */}
        <div className="dealer-crm-config__panel dealer-crm-config__panel--detail">
          {!selectedDealer ? (
            <div className="dealer-crm-config__empty-state">
              <span className="dealer-crm-config__empty-icon">
                <Plug size={26} strokeWidth={1.6} />
              </span>
              <h3>Select a dealer</h3>
              <p>Choose a dealer on the left to set up how it connects to its CRM.</p>
              <ol className="dealer-crm-config__empty-steps">
                <li>Connect the dealer's CRM</li>
                <li>Map fields and statuses</li>
                <li>Watch the activity log</li>
              </ol>
            </div>
          ) : (
            <>
              <div className="dealer-crm-config__detail-header">
                <div className="dealer-crm-config__detail-id">
                  <span className="dealer-crm-config__detail-avatar">
                    <img src={mgLogo} alt="" />
                  </span>
                  <div>
                    <h2>{selectedDealer.dealer_name}</h2>
                    <div className="dealer-crm-config__detail-sub">
                      <span className="dealer-crm-config__detail-code">{selectedDealer.dealer_code}</span>
                      {/* Connected is already shown by the badge; only the next step is spelled out. */}
                      {!configLoading && isExternalCrm && !isConnectionVerified && (
                        <span className="dealer-crm-config__header-note">
                          <ShieldCheck size={13} />
                          Fill in the CRM details, then test the connection to start syncing.
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                {/* NEW: simplified to just Connected / Not Connected —
                    the granular ACTIVE/CONFIGURING/ERROR/etc vocabulary
                    is still visible in the Activity Log per-row, just not
                    duplicated here at the top. */}
                {!configLoading && (
                  <div className="dealer-crm-config__header-mode">
        <div className="dealer-crm-config__mode-toggle" role="radiogroup" aria-label="Integration type">
          <label
            className={`dealer-crm-config__mode-card ${
              config.integration_type === "PORTAL" ? "dealer-crm-config__mode--active" : ""
            }`}
          >
            <input
              type="radio"
              name="integration_type"
              checked={config.integration_type === "PORTAL"}
              onChange={() => handleConfigChange("integration_type", "PORTAL")}
            />
            <span className="dealer-crm-config__mode-icon">
              <Store size={18} />
            </span>
            <span className="dealer-crm-config__mode-text" title="Standard Catalyst portal, no setup needed">
              <strong>Dealer Portal</strong>
              <small>Standard Catalyst portal, no setup needed</small>
            </span>
          </label>
          <label
            className={`dealer-crm-config__mode-card ${
              config.integration_type === "EXTERNAL_CRM" ? "dealer-crm-config__mode--active" : ""
            }`}
          >
            <input
              type="radio"
              name="integration_type"
              checked={config.integration_type === "EXTERNAL_CRM"}
              onChange={() => handleConfigChange("integration_type", "EXTERNAL_CRM")}
            />
            <span className="dealer-crm-config__mode-icon">
              <Plug size={18} />
            </span>
            <span className="dealer-crm-config__mode-text" title="Sync leads with the dealer's own CRM">
              <strong>External CRM</strong>
              <small>Sync leads with the dealer's own CRM</small>
            </span>
          </label>
        </div>
                  </div>
                )}
                <div className="dealer-crm-config__detail-status">
                  {isExternalCrm && (
                    <label
                      className={`dealer-crm-config__push ${!isTopConnected ? "dealer-crm-config__push--disabled" : ""}`}
                      title={
                        isViewUser
                          ? viewOnlyTitle
                          : !isTopConnected
                            ? "Connect the dealer's CRM to use this switch"
                            : "Off: new leads for this dealer are not pushed until you turn it back on"
                      }
                    >
                      <span className="dealer-crm-config__push-label">Push leads</span>
                      <span className="dealer-crm-config__toggle-switch">
                        <input
                          type="checkbox"
                          role="switch"
                          aria-label="Push leads to this dealer"
                          checked={isTopConnected && isPushOn(config.push_enabled)}
                          disabled={!isTopConnected || isViewUser || pushBusy || configLoading}
                          onChange={handlePushToggle}
                        />
                        <span className="dealer-crm-config__toggle-slider" />
                      </span>
                    </label>
                  )}
                  {selectedDealer.region && <Badge tone="info">{selectedDealer.region}</Badge>}
                  {isExternalCrm && <Badge tone="neutral">{CRM_TYPE_LABELS[config.crm_type] || "External CRM"}</Badge>}
                  <Badge tone={isTopConnected ? "active" : "neutral"} fixed>
                    {isTopConnected ? "Connected" : "Not Connected"}
                  </Badge>
                  {!configLoading && config.ROWID && !isViewUser && isExternalCrm && (
                    <button
                      type="button"
                      className="dealer-crm-config__info-icon"
                      onClick={openWebhookInfo}
                      title="Connection details: CRM, webhook URL and secret"
                      aria-label={`Connection details for ${selectedDealer.dealer_name}`}
                    >
                      <Info size={16} />
                    </button>
                  )}
                  {/* Only a saved integration can be removed (it has a ROWID). */}
                  {!configLoading && config.ROWID && !isViewUser && (
                    <button
                      type="button"
                      className="dealer-crm-config__remove-icon"
                      onClick={openRemoveDialog}
                      disabled={removeBusy}
                      title="Delete this dealer's CRM connection"
                      aria-label={`Delete the CRM connection for ${selectedDealer.dealer_name}`}
                    >
                      <Trash2 size={16} />
                    </button>
                  )}
                </div>
              </div>

              <div className="dealer-crm-config__tabs" role="tablist">
                <button
                  className={tabStepClass("connection", tab, stepCompleted)}
                  role="tab"
                  aria-selected={tab === "connection"}
                  onClick={() => handleTabChange("connection")}
                >
                  <ShieldCheck size={14} /> Connection
                </button>
                <button
                  className={tabStepClass("fields", tab, stepCompleted)}
                  role="tab"
                  aria-selected={tab === "fields"}
                  onClick={() => !mappingsLocked && handleTabChange("fields")}
                  disabled={!isExternalCrm}
                  title={mappingsLocked ? "Test the connection successfully first to unlock field mapping" : undefined}
                >
                  {mappingsLocked ? <Lock size={13} /> : <ArrowLeftRight size={14} />} Field Mapping
                </button>
                <button
                  className={tabStepClass("status", tab, stepCompleted)}
                  role="tab"
                  aria-selected={tab === "status"}
                  onClick={() => !mappingsLocked && handleTabChange("status")}
                  disabled={!isExternalCrm}
                  title={mappingsLocked ? "Test the connection successfully first to unlock status mapping" : undefined}
                >
                  {mappingsLocked ? <Lock size={13} /> : <ListChecks size={14} />} Status Mapping
                </button>
                <button
                  className={tabStepClass("logs", tab, stepCompleted)}
                  role="tab"
                  aria-selected={tab === "logs"}
                  onClick={() => handleTabChange("logs")}
                >
                  <ScrollText size={14} /> Activity Log
                </button>
              </div>

              {configLoading ? (
                <div className="dealer-crm-config__skeleton-block" aria-busy="true">
                  {[0, 1, 2].map((i) => (
                    <div className="dealer-crm-config__skeleton-field" key={i}>
                      <Skeleton width={120} height={11} />
                      <Skeleton width="100%" height={40} radius="var(--radius-md)" />
                    </div>
                  ))}
                </div>
              ) : (
                <>
                  {tab === "connection" && (
                    <div className="dealer-crm-config__form">
                      {config.integration_type === "PORTAL" ? (
                        <p className="dealer-crm-config__portal-note">
                          This dealer uses the standard Catalyst dealer portal. No further configuration is needed —
                          existing invitation and lead sync behaviour applies unchanged.
                        </p>
                      ) : showConnectionSummary ? (
                        <ConnectionSummary
                          config={config}
                          hasStoredCredential={hasStoredCredential}
                          hasWebhookSigningSecret={hasWebhookSigningSecret}
                          canEdit={!isViewUser}
                          onEdit={() => setEditingConnection(true)}
                        />
                      ) : (
                        <>
                          {editingConnection && (
                            <div className="dealer-crm-config__edit-banner">
                              <span>
                                <Pencil size={14} /> Editing the connection. Save to apply, or cancel to keep the current settings.
                              </span>
                              <button type="button" className="dealer-crm-config__link-button" onClick={cancelConnectionEdit}>
                                Cancel
                              </button>
                            </div>
                          )}
                          <div className="dealer-crm-config__section-title">CRM details</div>

                          <div className="dealer-crm-config__field-row">
                            <label>Which CRM does this dealer use?</label>
                            <Dropdown
                              ariaLabel="CRM type"
                              value={config.crm_type}
                              onChange={(v) => handleConfigChange("crm_type", v)}
                              options={[
                                { value: "GENERIC_REST", label: "Generic REST API" },
                                { value: "ZOHO_CRM", label: "Zoho CRM (dealer's own account)" },
                                { value: "FUSION_SD", label: "Fusion SD" },
                                { value: "DEALER_STUDIO", label: "Dealer Studio" },
                                { value: "AUTOPLAY", label: "AutoPlay" },
                              ]}
                            />
                          </div>

                          <div className="dealer-crm-config__field-row">
                            <label>CRM name (for your reference)</label>
                            <input
                              value={config.crm_name}
                              onChange={(e) => handleConfigChange("crm_name", e.target.value)}
                              placeholder="e.g. Salesforce, Dealer's Custom CRM"
                            />
                          </div>

                          <div className="dealer-crm-config__field-row">
                            <label>Base URL</label>
                            <input
                              value={config.base_url}
                              onChange={(e) => handleConfigChange("base_url", e.target.value)}
                              placeholder={isFusionSd ? "https://qa.fusionamspro.com/api/leadapi" : isAutoPlay ? AUTOPLAY_BASE_URL : "https://dealer-crm.example.com"}
                            />
                            <span className="dealer-crm-config__field-hint">
                              {isFusionSd
                                ? "Fusion SD's QA environment base URL shown above — replace with their production URL when Fusion provides one."
                                : isAutoPlay
                                ? "AutoPlay's API base URL (https://api.autoplayauto.com)."
                                : isDealerStudio
                                ? "Dealer Studio's API base URL — Dealer Studio support (support@dealerstudio.com.au) provides it with the API key and test dealership."
                                : "The web address of the dealer's CRM's API — they can provide this, or it's shown in their CRM's developer/API settings."}
                            </span>
                          </div>

                          {!isZohoCrm && !isFusionSd && !isDealerStudio && !isAutoPlay && (
                            <div className="dealer-crm-config__field-row">
                              <label>Authentication method</label>
                              <Dropdown
                                ariaLabel="Authentication type"
                                value={config.auth_type}
                                onChange={(v) => handleConfigChange("auth_type", v)}
                                options={AUTH_TYPES}
                              />
                            </div>
                          )}

                          <div className="dealer-crm-config__section-title">Credentials</div>

                          {isZohoCrm ? (
                            <>
                              <div className="dealer-crm-config__field-row">
                                <label>Accounts domain</label>
                                <input
                                  value={config.oauth_accounts_domain || ""}
                                  onChange={(e) => handleConfigChange("oauth_accounts_domain", e.target.value)}
                                  placeholder="https://accounts.zoho.in"
                                />
                                <span className="dealer-crm-config__field-hint">
                                  Matches the dealer's Zoho region — .com, .in, .eu, .com.au, etc.
                                </span>
                              </div>

                              {showMaskedCredentials ? (
                                <>
                                  <div className="dealer-crm-config__credentials-grid">
                                    <div className="dealer-crm-config__field-row">
                                      <label>Client ID</label>
                                      <input type="password" value={MASKED_CREDENTIAL_PLACEHOLDER} disabled readOnly />
                                    </div>
                                    <div className="dealer-crm-config__field-row">
                                      <label>Client Secret</label>
                                      <input type="password" value={MASKED_CREDENTIAL_PLACEHOLDER} disabled readOnly />
                                    </div>
                                    <div className="dealer-crm-config__field-row">
                                      <label>Refresh Token</label>
                                      <input type="password" value={MASKED_CREDENTIAL_PLACEHOLDER} disabled readOnly />
                                    </div>
                                  </div>
                                  <span className="dealer-crm-config__field-hint">
                                    Credentials are saved and encrypted.{" "}
                                    <button
                                      type="button"
                                      className="dealer-crm-config__link-button"
                                      onClick={() => setEditingCredentials(true)}
                                      disabled={isViewUser}
                                      title={viewOnlyTitle}
                                    >
                                      Edit credentials
                                    </button>
                                  </span>
                                </>
                              ) : (
                                <>
                                  <div className="dealer-crm-config__credentials-grid">
                                    <div className="dealer-crm-config__field-row">
                                      <label>Client ID</label>
                                      <input
                                        type="password"
                                        value={oauthClientId}
                                        onChange={(e) => setOauthClientId(e.target.value)}
                                        placeholder="Enter Client ID"
                                        autoComplete="new-password"
                                      />
                                    </div>
                                    <div className="dealer-crm-config__field-row">
                                      <label>Client Secret</label>
                                      <input
                                        type="password"
                                        value={oauthClientSecret}
                                        onChange={(e) => setOauthClientSecret(e.target.value)}
                                        placeholder="Enter Client Secret"
                                        autoComplete="new-password"
                                      />
                                    </div>
                                    <div className="dealer-crm-config__field-row">
                                      <label>Refresh Token</label>
                                      <input
                                        type="password"
                                        value={oauthRefreshToken}
                                        onChange={(e) => setOauthRefreshToken(e.target.value)}
                                        placeholder="Enter Refresh Token"
                                        autoComplete="new-password"
                                      />
                                    </div>
                                  </div>
                                  {hasStoredCredential && (
                                    <button
                                      type="button"
                                      className="dealer-crm-config__link-button"
                                      onClick={resetCredentialInputs}
                                    >
                                      Cancel
                                    </button>
                                  )}
                                </>
                              )}
                            </>
                          ) : isAutoPlay ? (
                            showMaskedCredentials ? (
                              <>
                                <div className="dealer-crm-config__credentials-grid">
                                  <div className="dealer-crm-config__field-row">
                                    <label>Client ID</label>
                                    <input type="password" value={MASKED_CREDENTIAL_PLACEHOLDER} disabled readOnly />
                                  </div>
                                  <div className="dealer-crm-config__field-row">
                                    <label>Client Secret</label>
                                    <input type="password" value={MASKED_CREDENTIAL_PLACEHOLDER} disabled readOnly />
                                  </div>
                                </div>
                                <span className="dealer-crm-config__field-hint">
                                  Credentials are saved and encrypted.{" "}
                                  <button
                                    type="button"
                                    className="dealer-crm-config__link-button"
                                    onClick={() => setEditingCredentials(true)}
                                    disabled={isViewUser}
                                    title={viewOnlyTitle}
                                  >
                                    Edit credentials
                                  </button>
                                </span>
                              </>
                            ) : (
                              <>
                                <div className="dealer-crm-config__credentials-grid">
                                  <div className="dealer-crm-config__field-row">
                                    <label>Client ID</label>
                                    <input
                                      type="password"
                                      value={autoplayClientId}
                                      onChange={(e) => setAutoplayClientId(e.target.value)}
                                      placeholder="Enter AutoPlay Client ID"
                                      autoComplete="new-password"
                                    />
                                  </div>
                                  <div className="dealer-crm-config__field-row">
                                    <label>Client Secret</label>
                                    <input
                                      type="password"
                                      value={autoplayClientSecret}
                                      onChange={(e) => setAutoplayClientSecret(e.target.value)}
                                      placeholder="Enter AutoPlay Client Secret"
                                      autoComplete="new-password"
                                    />
                                  </div>
                                </div>
                                <span className="dealer-crm-config__field-hint">
                                  The OAuth client credentials AutoPlay issued for MG. They are encrypted when saved.
                                </span>
                                {hasStoredCredential && (
                                  <button
                                    type="button"
                                    className="dealer-crm-config__link-button"
                                    onClick={resetCredentialInputs}
                                  >
                                    Cancel
                                  </button>
                                )}
                              </>
                            )
                          ) : isFusionSd ? (
                            <>
                              {showMaskedCredentials ? (
                                <>
                                  <div className="dealer-crm-config__credentials-grid">
                                    <div className="dealer-crm-config__field-row">
                                      <label>Access Key</label>
                                      <input type="password" value={MASKED_CREDENTIAL_PLACEHOLDER} disabled readOnly />
                                    </div>
                                    <div className="dealer-crm-config__field-row">
                                      <label>Secret Key</label>
                                      <input type="password" value={MASKED_CREDENTIAL_PLACEHOLDER} disabled readOnly />
                                    </div>
                                  </div>
                                  <span className="dealer-crm-config__field-hint">
                                    Credentials are saved and encrypted.{" "}
                                    <button
                                      type="button"
                                      className="dealer-crm-config__link-button"
                                      onClick={() => setEditingCredentials(true)}
                                      disabled={isViewUser}
                                      title={viewOnlyTitle}
                                    >
                                      Edit credentials
                                    </button>
                                  </span>
                                </>
                              ) : (
                                <>
                                  <div className="dealer-crm-config__credentials-grid">
                                    <div className="dealer-crm-config__field-row">
                                      <label>Access Key</label>
                                      <input
                                        type="password"
                                        value={fusionAccessKey}
                                        onChange={(e) => setFusionAccessKey(e.target.value)}
                                        placeholder="Enter Access Key"
                                        autoComplete="new-password"
                                      />
                                    </div>
                                    <div className="dealer-crm-config__field-row">
                                      <label>Secret Key</label>
                                      <input
                                        type="password"
                                        value={fusionSecretKey}
                                        onChange={(e) => setFusionSecretKey(e.target.value)}
                                        placeholder="Enter Secret Key"
                                        autoComplete="new-password"
                                      />
                                    </div>
                                  </div>
                                  {hasStoredCredential && (
                                    <button
                                      type="button"
                                      className="dealer-crm-config__link-button"
                                      onClick={resetCredentialInputs}
                                    >
                                      Cancel
                                    </button>
                                  )}
                                </>
                              )}
                              {/* Fusion signs its status webhooks with a secret the dealer issues (Standard Webhooks). */}
                              <div className="dealer-crm-config__field-row">
                                <label>Webhook Signing Secret</label>
                                <input
                                  type="password"
                                  value={fusionSigningSecret}
                                  onChange={(e) => setFusionSigningSecret(e.target.value)}
                                  placeholder={hasWebhookSigningSecret ? MASKED_CREDENTIAL_PLACEHOLDER : "whsec_..."}
                                  autoComplete="new-password"
                                  disabled={isViewUser}
                                  title={viewOnlyTitle}
                                />
                                <span className="dealer-crm-config__field-hint">
                                  {hasWebhookSigningSecret
                                    ? "A signing secret is saved and encrypted. Enter a new one only to replace it."
                                    : "The secret Fusion signs this dealer's webhooks with. Needed for status updates from Fusion."}
                                </span>
                              </div>
                            </>
                          ) : showMaskedCredentials ? (
                            <div className="dealer-crm-config__field-row">
                              <label>{genericCredentialLabel()}</label>
                              <input type="password" value={MASKED_CREDENTIAL_PLACEHOLDER} disabled readOnly />
                              <span className="dealer-crm-config__field-hint">
                                A credential is saved and encrypted.{" "}
                                <button
                                  type="button"
                                  className="dealer-crm-config__link-button"
                                  onClick={() => setEditingCredentials(true)}
                                  disabled={isViewUser}
                                  title={viewOnlyTitle}
                                >
                                  Edit credential
                                </button>
                              </span>
                            </div>
                          ) : (
                            <div className="dealer-crm-config__field-row">
                              <label>{genericCredentialLabel()}</label>
                              <input
                                type="password"
                                value={credentialValue}
                                onChange={(e) => setCredentialValue(e.target.value)}
                                placeholder="Enter credential"
                                autoComplete="new-password"
                              />
                              {hasStoredCredential && (
                                <button
                                  type="button"
                                  className="dealer-crm-config__link-button"
                                  onClick={resetCredentialInputs}
                                >
                                  Cancel
                                </button>
                              )}
                            </div>
                          )}

                          {isDealerStudio && (
                            // Dealer Studio signs its Lead Cluster Webhook (X-Signature) with a secret it issues on request.
                            <div className="dealer-crm-config__field-row">
                              <label>Webhook Signing Secret</label>
                              <input
                                type="password"
                                value={fusionSigningSecret}
                                onChange={(e) => setFusionSigningSecret(e.target.value)}
                                placeholder={hasWebhookSigningSecret ? MASKED_CREDENTIAL_PLACEHOLDER : "Secret from Dealer Studio"}
                                autoComplete="new-password"
                                disabled={isViewUser}
                                title={viewOnlyTitle}
                              />
                              <span className="dealer-crm-config__field-hint">
                                {hasWebhookSigningSecret
                                  ? "A signing secret is saved and encrypted. Enter a new one only to replace it."
                                  : "The secret Dealer Studio signs this dealer's webhooks with (ask support@dealerstudio.com.au). Needed for status updates from Dealer Studio."}
                              </span>
                            </div>
                          )}

                          {isDealerStudio && (
                            <div className="dealer-crm-config__field-row">
                              <label>Dealership Slug</label>
                              <input
                                value={config.dealership_slug || ""}
                                onChange={(e) => handleConfigChange("dealership_slug", e.target.value)}
                                placeholder="e.g. mg-test"
                                autoComplete="off"
                                disabled={isViewUser}
                                title={viewOnlyTitle}
                              />
                              <span className="dealer-crm-config__field-hint">
                                Dealer Studio's slug for this dealership. When set, it is sent instead of MG's dealer code.
                                Leave blank only if Dealer Studio has set this dealer's MG code up on their side.
                              </span>
                            </div>
                          )}

                          {isDealerStudio && (
                            <div className="dealer-crm-config__field-row">
                              <label>Dealership Location ID</label>
                              <input
                                value={config.dealership_location_id || ""}
                                onChange={(e) => handleConfigChange("dealership_location_id", e.target.value.replace(/\D/g, ""))}
                                placeholder="e.g. 4821"
                                inputMode="numeric"
                                autoComplete="off"
                                disabled={isViewUser}
                                title={viewOnlyTitle}
                              />
                              <span className="dealer-crm-config__field-hint">
                                Dealer Studio's numeric location id for this dealer, sent as <code>location_id</code> with every lead.
                                Needed when several dealers share one dealership slug. Leave blank if this dealer has its own slug.
                              </span>
                            </div>
                          )}

                          {isAutoPlay && (
                            <>
                              <div className="dealer-crm-config__section-title">AutoPlay account</div>
                              <div className="dealer-crm-config__credentials-grid">
                                {[
                                  ["autoplay_dealer_id", "AutoPlay Dealer ID", "e.g. 2220"],
                                  ["autoplay_yard_id", "AutoPlay Yard ID", "e.g. 10520"],
                                  ["autoplay_source_id", "Source ID", "e.g. 2685"],
                                  ["autoplay_campaign_id", "Book a Test Drive Campaign ID", "e.g. 17188"],
                                ].map(([field, label, placeholder]) => (
                                  <div className="dealer-crm-config__field-row" key={field}>
                                    <label>{label}</label>
                                    <input
                                      value={config[field] || ""}
                                      onChange={(e) => handleConfigChange(field, e.target.value.replace(/\D/g, ""))}
                                      placeholder={placeholder}
                                      inputMode="numeric"
                                      autoComplete="off"
                                      disabled={isViewUser}
                                      title={viewOnlyTitle}
                                    />
                                  </div>
                                ))}
                              </div>
                              <span className="dealer-crm-config__field-hint">
                                AutoPlay's numeric ids for this dealer, sent with every lead. Dealer ID and the Test Drive
                                campaign are required. Only Test Drive enquiries are sent to AutoPlay for now.
                              </span>
                            </>
                          )}

                          <div className="dealer-crm-config__section-title">Lead endpoints</div>

                          <div className="dealer-crm-config__field-row-inline">
                            <div>
                              <label>Create Lead URL path</label>
                              <input
                                value={config.create_lead_endpoint}
                                onChange={(e) => handleConfigChange("create_lead_endpoint", e.target.value)}
                                placeholder={isZohoCrm ? "/crm/v8/Leads" : isFusionSd ? "/v1/leads" : (isDealerStudio || isAutoPlay) ? "/api/v1/leads" : "/api/leads"}
                              />
                            </div>
                            <div>
                              <label>Update Lead URL path</label>
                              <input
                                value={config.update_lead_endpoint}
                                onChange={(e) => handleConfigChange("update_lead_endpoint", e.target.value)}
                                placeholder={isZohoCrm ? "/crm/v8/Leads/{externalLeadId}" : "/api/leads/{externalLeadId}"}
                              />
                            </div>
                            <div>
                              <label>Create method</label>
                              <Dropdown
                                ariaLabel="Create HTTP method"
                                value={config.http_method}
                                onChange={(v) => handleConfigChange("http_method", v)}
                                options={HTTP_METHODS}
                              />
                            </div>
                            <div>
                              <label>Update method</label>
                              <Dropdown
                                ariaLabel="Update HTTP method"
                                value={config.update_http_method || "PUT"}
                                onChange={(v) => handleConfigChange("update_http_method", v)}
                                options={HTTP_METHODS}
                              />
                            </div>
                          </div>

                          {/* NEW: toggle-switch style instead of a plain
                              checkbox. Same checked/onChange wiring —
                              config.webhook_enabled and
                              handleConfigChange are untouched. */}
                          <label className="dealer-crm-config__toggle-row">
                            <span className="dealer-crm-config__toggle-switch">
                              <input
                                type="checkbox"
                                checked={config.webhook_enabled}
                                onChange={(e) => handleConfigChange("webhook_enabled", e.target.checked)}
                              />
                              <span className="dealer-crm-config__toggle-slider" />
                            </span>
                            <span className="dealer-crm-config__toggle-row-label">
                              Let the dealer's CRM send updates back to us automatically
                            </span>
                          </label>

                          {testResult && (
                            <div
                              className={`dealer-crm-config__test-result ${
                                testResult.ok ? "dealer-crm-config__test-result--ok" : "dealer-crm-config__test-result--error"
                              }`}
                            >
                              {testResult.ok ? (
                                <>Connection successful — the dealer's CRM responded in {testResult.responseTimeMs}ms.</>
                              ) : (
                                <>Connection failed{testResult.httpStatus ? ` (HTTP ${testResult.httpStatus})` : ""}: {testResult.message}</>
                              )}
                            </div>
                          )}
                        </>
                      )}

                      <div className="dealer-crm-config__actions">
                        {isExternalCrm && (
                          <button
                            type="button"
                            className="dealer-crm-config__button--outline"
                            onClick={handleTestConnection}
                            disabled={testing || !config.base_url || isViewUser}
                            title={viewOnlyTitle}
                          >
                            {testing ? <Loader2 size={14} className="dealer-crm-config__spin" /> : <RefreshCw size={14} />}
                            {testing ? "Connecting…" : "Connect Dealer CRM"}
                          </button>
                        )}

                        {isExternalCrm && isZohoCrm && (
                          <button
                            type="button"
                            className="dealer-crm-config__button--outline"
                            onClick={handleRegisterWebhook}
                            disabled={webhookRegistering || testing || isConnectionDirty || !hasStoredCredential || !config.webhook_enabled || isViewUser}
                            title={viewOnlyTitle}
                          >
                            {webhookRegistering ? <Loader2 size={14} className="dealer-crm-config__spin" /> : <RefreshCw size={14} />}
                            {webhookRegistering ? "Renewing webhook…" : "Renew Dealer Webhook"}
                          </button>
                        )}

                        {isConnectionDirty && (
                          <div className="dealer-crm-config__unsaved-bar">
                            <span className="dealer-crm-config__unsaved-text">
                              <span className="dealer-crm-config__unsaved-dot" />
                              Unsaved changes
                            </span>
                            <button
                              type="button"
                              className={`dealer-crm-config__button--primary ${saveSuccess ? "dealer-crm-config__button--success" : ""}`}
                              onClick={handleSaveConnection}
                              disabled={saving || isViewUser}
                              title={viewOnlyTitle}
                            >
                              {saveButtonContent("Save Configuration")}
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {tab === "fields" && isExternalCrm && (
                    mappingsLocked ? (
                      <div className="dealer-crm-config__locked-state">
                        <Lock size={22} strokeWidth={1.5} />
                        <p>Test the connection on the Connection tab first — field mapping unlocks once it succeeds.</p>
                      </div>
                    ) : (
                      <div className="dealer-crm-config__mapping-table">
                        <p className="dealer-crm-config__mapping-intro">
                          Tell us which field in the dealer's CRM matches each of our fields, so lead details line up
                          correctly on both sides.
                        </p>
                        {isDealerStudio && (
                          <button
                            type="button"
                            className="dealer-crm-config__button--outline"
                            onClick={applyDealerStudioDefaultFieldMap}
                            disabled={saving || isViewUser}
                            title={viewOnlyTitle}
                          >
                            <ShieldCheck size={14} />
                            Load Dealer Studio default map
                          </button>
                        )}
                        {isAutoPlay && (
                          <button
                            type="button"
                            className="dealer-crm-config__button--outline"
                            onClick={applyAutoPlayDefaultFieldMap}
                            disabled={saving || isViewUser}
                            title={viewOnlyTitle}
                          >
                            <ShieldCheck size={14} />
                            Load AutoPlay default map
                          </button>
                        )}
                        {isFusionSd && (
                          <button
                            type="button"
                            className="dealer-crm-config__button--outline"
                            onClick={applyFusionDefaultFieldMap}
                            disabled={saving || isViewUser}
                            title={viewOnlyTitle}
                          >
                            <ShieldCheck size={14} />
                            Load Fusion default map
                          </button>
                        )}
                        <div className="dealer-crm-config__mapping-header">
                          <span>Our Field</span>
                          <span />
                          <span>Dealer CRM Field</span>
                          <span>Required</span>
                          <span />
                        </div>
                        {fieldMappings.map((mapping, index) => {
                          if (isFieldRowSaved(mapping, index)) {
                            return (
                              <div
                                className="dealer-crm-config__mapping-row dealer-crm-config__mapping-row--saved"
                                key={index}
                              >
                                <div className="dealer-crm-config__mapping-saved-label">
                                  <CheckCircle2 size={15} className="dealer-crm-config__mapping-check" />
                                  <span className="dealer-crm-config__mapping-saved-text">
                                    {ourFieldLabel(mapping.source_field)}
                                    <span className="dealer-crm-config__mapping-arrow-inline">→</span>
                                    {mapping.target_field}
                                  </span>
                                </div>
                                <label className="dealer-crm-config__toggle-switch dealer-crm-config__toggle-switch--compact">
                                  <input
                                    type="checkbox"
                                    checked={mapping.required}
                                    onChange={(e) => handleFieldMappingChange(index, "required", e.target.checked)}
                                  />
                                  <span className="dealer-crm-config__toggle-slider" />
                                </label>
                                <div className="dealer-crm-config__mapping-row-actions">
                                  <button
                                    type="button"
                                    className="dealer-crm-config__icon-button"
                                    onClick={() => startEditingFieldMapping(index)}
                                    aria-label="Edit mapping"
                                    disabled={isViewUser}
                                    title={viewOnlyTitle}
                                  >
                                    <Pencil size={14} />
                                  </button>
                                  <button
                                    type="button"
                                    className="dealer-crm-config__icon-button dealer-crm-config__icon-button--danger"
                                    onClick={() => removeFieldMapping(index)}
                                    aria-label="Delete mapping"
                                    disabled={isViewUser}
                                    title={viewOnlyTitle}
                                  >
                                    <Trash2 size={14} />
                                  </button>
                                </div>
                              </div>
                            );
                          }
                          return (
                            <div className="dealer-crm-config__mapping-row" key={index}>
                              <Dropdown
                                ariaLabel="Our field"
                                value={mapping.source_field}
                                onChange={(v) => handleFieldMappingChange(index, "source_field", v)}
                                options={OUR_FIELD_OPTIONS}
                              />
                              <span className="dealer-crm-config__mapping-arrow">→</span>
                              <input
                                value={mapping.target_field}
                                onChange={(e) => handleFieldMappingChange(index, "target_field", e.target.value)}
                                placeholder="Dealer CRM field name"
                              />
                              <label className="dealer-crm-config__toggle-switch dealer-crm-config__toggle-switch--compact">
                                <input
                                  type="checkbox"
                                  checked={mapping.required}
                                  onChange={(e) => handleFieldMappingChange(index, "required", e.target.checked)}
                                />
                                <span className="dealer-crm-config__toggle-slider" />
                              </label>
                              <button
                                type="button"
                                className="dealer-crm-config__icon-button dealer-crm-config__icon-button--danger"
                                onClick={() => removeFieldMapping(index)}
                                aria-label="Remove mapping"
                                disabled={isViewUser}
                                title={viewOnlyTitle}
                              >
                                <Trash2 size={14} />
                              </button>
                            </div>
                          );
                        })}
                        <button
                          type="button"
                          className="dealer-crm-config__add-mapping"
                          onClick={addFieldMapping}
                          disabled={isViewUser}
                          title={viewOnlyTitle}
                        >
                          + Add another field
                        </button>

                        <div className="dealer-crm-config__actions">
                          <button
                            type="button"
                            className={`dealer-crm-config__button--primary ${
                              saveSuccess ? "dealer-crm-config__button--success" : ""
                            }`}
                            onClick={handleSaveMappings}
                            disabled={saving || isViewUser}
                            title={viewOnlyTitle}
                          >
                            {saveButtonContent("Save Field Mapping")}
                          </button>
                        </div>
                      </div>
                    )
                  )}

                  {tab === "status" && isExternalCrm && (
                    mappingsLocked ? (
                      <div className="dealer-crm-config__locked-state">
                        <Lock size={22} strokeWidth={1.5} />
                        <p>Test the connection on the Connection tab first — status mapping unlocks once it succeeds.</p>
                      </div>
                    ) : (
                      <div className="dealer-crm-config__mapping-table">
                        <p className="dealer-crm-config__mapping-intro">
                          Match each MG lifecycle status to the approved dealer value. Saving creates both directions; MG-only states such as Update Pending, Dealer Unavailable and Unattended Alert are intentionally excluded.
                        </p>
                        <button
                          type="button"
                          className="dealer-crm-config__button--outline"
                          onClick={handleRefreshStatusPicklist}
                          disabled={picklistRefreshing || isViewUser}
                          title={viewOnlyTitle}
                        >
                          {picklistRefreshing ? <Loader2 size={14} className="dealer-crm-config__spin" /> : <RefreshCw size={14} />}
                          {picklistRefreshing ? "Refreshing…" : "Refresh statuses from CRM"}
                        </button>

                        {selectedDealer?.dealer_code === "AU008" && config.crm_type === "ZOHO_CRM" && (
                          <button
                            type="button"
                            className="dealer-crm-config__button--outline"
                            onClick={applyVerifiedAu008StatusMap}
                            disabled={saving || isViewUser}
                            title={viewOnlyTitle}
                          >
                            <ShieldCheck size={14} />
                            Load verified AU008 map
                          </button>
                        )}

                        {isAutoPlay && (
                          <button
                            type="button"
                            className="dealer-crm-config__button--outline"
                            onClick={applyAutoPlayDefaultStatusMap}
                            disabled={saving || isViewUser}
                            title={viewOnlyTitle}
                          >
                            <ShieldCheck size={14} />
                            Load AutoPlay default map
                          </button>
                        )}

                        {isDealerStudio && (
                          <button
                            type="button"
                            className="dealer-crm-config__button--outline"
                            onClick={applyDealerStudioDefaultStatusMap}
                            disabled={saving || isViewUser}
                            title={viewOnlyTitle}
                          >
                            <ShieldCheck size={14} />
                            Load Dealer Studio default map
                          </button>
                        )}
                        {isFusionSd && (
                          <button
                            type="button"
                            className="dealer-crm-config__button--outline"
                            onClick={applyFusionDefaultStatusMap}
                            disabled={saving || isViewUser}
                            title={viewOnlyTitle}
                          >
                            <ShieldCheck size={14} />
                            Load Fusion default map
                          </button>
                        )}

                        {statusMappings.some((mapping, index) => !isStatusRowSaved(mapping, index)) && (
                          <div className="dealer-crm-config__mapping-header dealer-crm-config__mapping-header--status">
                            <span>MG status</span>
                            <span />
                            <span>Dealer value</span>
                            <span className="dealer-crm-config__mapping-header-center">Inbound only</span>
                            <span className="dealer-crm-config__mapping-header-center">Outbound only</span>
                            <span />
                          </div>
                        )}

                        {statusMappings.map((mapping, index) => {
                          if (isStatusRowSaved(mapping, index)) {
                            return (
                              <div
                                className="dealer-crm-config__mapping-row dealer-crm-config__mapping-row--saved"
                                key={index}
                              >
                                <div className="dealer-crm-config__mapping-saved-label">
                                  <CheckCircle2 size={15} className="dealer-crm-config__mapping-check" />
                                  <span className="dealer-crm-config__mapping-saved-text">
                                    {mapping.inbound_only ? (
                                      <>
                                        {ourStatusLabel(mapping.source_status)}
                                        <span className="dealer-crm-config__mapping-arrow-inline">←</span>
                                        {mapping.target_status}
                                        <span className="dealer-crm-config__mapping-arrow-inline">(inbound only)</span>
                                      </>
                                    ) : mapping.outbound_only ? (
                                      <>
                                        {ourStatusLabel(mapping.source_status)}
                                        <span className="dealer-crm-config__mapping-arrow-inline">→</span>
                                        {mapping.target_status}
                                        <span className="dealer-crm-config__mapping-arrow-inline">(outbound only)</span>
                                      </>
                                    ) : (
                                      <>
                                        {ourStatusLabel(mapping.source_status)}
                                        <span className="dealer-crm-config__mapping-arrow-inline">↔</span>
                                        {mapping.target_status}
                                      </>
                                    )}
                                  </span>
                                </div>
                                <div className="dealer-crm-config__mapping-row-actions">
                                  <button
                                    type="button"
                                    className="dealer-crm-config__icon-button"
                                    onClick={() => startEditingStatusMapping(index)}
                                    aria-label="Edit status mapping"
                                    disabled={isViewUser}
                                    title={viewOnlyTitle}
                                  >
                                    <Pencil size={14} />
                                  </button>
                                  <button
                                    type="button"
                                    className="dealer-crm-config__icon-button dealer-crm-config__icon-button--danger"
                                    onClick={() => removeStatusMapping(index)}
                                    aria-label="Delete status mapping"
                                    disabled={isViewUser}
                                    title={viewOnlyTitle}
                                  >
                                    <Trash2 size={14} />
                                  </button>
                                </div>
                              </div>
                            );
                          }
                          return (
                            <div className="dealer-crm-config__mapping-row dealer-crm-config__mapping-row--status" key={index}>
                              <Dropdown
                                ariaLabel="Our status"
                                value={mapping.source_status}
                                onChange={(v) => handleStatusMappingChange(index, "source_status", v)}
                                options={[{ value: "", label: "Select status…" }, ...statusOptionsFor(mapping.source_status)]}
                              />
                              <span className="dealer-crm-config__mapping-arrow">→</span>
                              <input
                                value={mapping.target_status}
                                onChange={(e) => handleStatusMappingChange(index, "target_status", e.target.value)}
                                placeholder="e.g. OPEN, IN_PROGRESS, HOT…"
                              />
                              <label
                                className="dealer-crm-config__toggle-switch dealer-crm-config__toggle-switch--compact"
                                title="Accept this dealer status coming in, but never send our status out as it"
                              >
                                <input
                                  type="checkbox"
                                  aria-label="Inbound only"
                                  checked={Boolean(mapping.inbound_only)}
                                  onChange={(e) => handleStatusMappingDirection(index, "inbound_only", e.target.checked)}
                                  disabled={isViewUser}
                                />
                                <span className="dealer-crm-config__toggle-slider" />
                              </label>
                              <label
                                className="dealer-crm-config__toggle-switch dealer-crm-config__toggle-switch--compact"
                                title="Send our status out as this dealer status, but never map it back to ours (lets several of our statuses share one dealer status)"
                              >
                                <input
                                  type="checkbox"
                                  aria-label="Outbound only"
                                  checked={Boolean(mapping.outbound_only)}
                                  onChange={(e) => handleStatusMappingDirection(index, "outbound_only", e.target.checked)}
                                  disabled={isViewUser}
                                />
                                <span className="dealer-crm-config__toggle-slider" />
                              </label>
                              <button
                                type="button"
                                className="dealer-crm-config__icon-button dealer-crm-config__icon-button--danger"
                                onClick={() => removeStatusMapping(index)}
                                aria-label="Remove mapping"
                                disabled={isViewUser}
                                title={viewOnlyTitle}
                              >
                                <Trash2 size={14} />
                              </button>
                            </div>
                          );
                        })}
                        <button
                          type="button"
                          className="dealer-crm-config__add-mapping"
                          onClick={addStatusMapping}
                          disabled={isViewUser}
                          title={viewOnlyTitle}
                        >
                          + Add another status
                        </button>

                        <div className="dealer-crm-config__actions">
                          <button
                            type="button"
                            className={`dealer-crm-config__button--primary ${
                              saveSuccess ? "dealer-crm-config__button--success" : ""
                            }`}
                            onClick={handleSaveMappings}
                            disabled={saving || isViewUser}
                            title={viewOnlyTitle}
                          >
                            {saveButtonContent("Save Status Mapping")}
                          </button>
                        </div>
                      </div>
                    )
                  )}

                  {tab === "logs" && (
                    <>
                      <Table
                        columns={logColumns}
                        rows={paginatedLogs}
                        loading={logsLoading}
                        emptyMessage="No integration activity yet"
                        onRowClick={(row) => setActiveLogDetail(row)}
                        showSerial={false}
                      />
                      {!logsLoading && logs.length > 0 && (
                        <PaginationBar
                          page={logsPage}
                          pageSize={logsPageSize}
                          total={logs.length}
                          onPageChange={setLogsPage}
                          onPageSizeChange={(size) => {
                            setLogsPageSize(size);
                            setLogsPage(1);
                          }}
                        />
                      )}
                    </>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </div>

      <LogDetailOffcanvas row={activeLogDetail} onClose={() => setActiveLogDetail(null)} />
    </div>
  );
}
