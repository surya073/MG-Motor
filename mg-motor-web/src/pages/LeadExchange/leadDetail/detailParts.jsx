import { Check, CircleCheck } from "lucide-react";
import PathBadge from "../../../ui/PathBadge/PathBadge";
import { CopyIcon } from "./icons";
import { STATUS_TONES } from "./leadPaths";

/**
 * detailParts.jsx
 * -----------------------------------------------------------------------
 * Small display pieces of the lead detail view: avatar initials, status pill,
 * path chips, CRM badge tone, detail and consent tiles.
 */

function initials(name) {
  return (name || "?")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join("");
}

/* ----------------------------------------------------------------
   Inline Icons
------------------------------------------------------------------ */

function StatusPill({ status }) {
  const tone = STATUS_TONES[status] || "neutral";

  return (
    <span className={`lead-detail__status-pill lead-detail__status-pill--${tone}`}>
      <span className="lead-detail__status-dot" />
      {status || "—"}
    </span>
  );
}

/* ----------------------------------------------------------------
   Path Chips — every distinct scenario this lead's journey has
   passed through, shown together in the hero and Integration Path
   card. The current/latest scenario is visually emphasized.
------------------------------------------------------------------ */

function PathChips({ paths, currentId }) {
  if (!paths || paths.length === 0) return null;

  return (
    <div className="lead-detail__path-chips">
      {paths.map((p) => {
        const isCurrent = p.id === currentId;
        return <PathBadge key={p.id} name={p.id} current={isCurrent} size="md" title={p.message} />;
      })}
    </div>
  );
}

/* ----------------------------------------------------------------
   Integration Path Card
------------------------------------------------------------------ */

// Colour of the dealer-CRM badge in the header (Fusion SD, Dealer Studio,
// Zoho CRM, or a custom CRM's name).
function crmBadgeTone(crm) {
  const name = String(crm || "").toLowerCase();
  if (name.includes("fusion")) return "fusion";
  if (name.includes("dealer studio")) return "studio";
  if (name.includes("zoho")) return "zoho";
  return "other";
}

/* ----------------------------------------------------------------
   More Details: banner header, red-bar section titles, icon tiles
------------------------------------------------------------------ */

function DetailTile({ icon: Icon, label, value, mono = false, copy = false, rawValue, copied, onCopy, tone, highlight = false }) {
  const shown = value === undefined || value === null || value === "" ? "—" : value;
  const copyable = copy && (rawValue ?? shown) && (rawValue ?? shown) !== "—";
  return (
    <div className={`md-tile${highlight ? " md-tile--highlight" : ""}`}>
      <span className="md-tile__icon" aria-hidden="true">
        <Icon size={20} strokeWidth={2} />
      </span>
      <div className="md-tile__body">
        <span className="md-tile__label">{label}</span>
        <span className="md-tile__valuerow">
          <span className={`md-tile__value${mono ? " md-tile__value--mono" : ""}${tone ? ` md-tile__value--${tone}` : ""}`} title={typeof shown === "string" ? shown : undefined}>
            {shown}
          </span>
          {copyable && (
            <button type="button" className="md-tile__copy" onClick={() => onCopy(rawValue ?? shown)} aria-label={`Copy ${label}`}>
              {copied ? <Check size={14} /> : <CopyIcon />}
            </button>
          )}
        </span>
      </div>
    </div>
  );
}

function ConsentTile({ icon: Icon, label, value }) {
  const yes = value === "Yes";
  return (
    <div className={`md-consent md-consent--${yes ? "yes" : "no"}`}>
      <span className="md-consent__icon" aria-hidden="true">
        <Icon size={24} strokeWidth={2} />
      </span>
      <div className="md-consent__body">
        <span className="md-consent__label">{label}</span>
        {yes ? (
          <span className="md-consent__pill">
            <CircleCheck size={15} strokeWidth={2.4} /> Yes
          </span>
        ) : (
          <span className="md-consent__value">{value}</span>
        )}
      </div>
      <Icon className="md-consent__watermark" size={88} strokeWidth={1.2} aria-hidden="true" />
    </div>
  );
}

export {
  initials,
  StatusPill,
  PathChips,
  crmBadgeTone,
  DetailTile,
  ConsentTile,
};
