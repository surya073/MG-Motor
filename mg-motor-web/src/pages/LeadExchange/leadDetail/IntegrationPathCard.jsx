import PathBadge from "../../../ui/PathBadge/PathBadge";
import { ArrowRightIcon, ClipboardIcon } from "../../../ui/icons";

/**
 * IntegrationPathCard.jsx
 * -----------------------------------------------------------------------
 * Card showing which Happy / Unhappy path the lead is on, its journey, and the
 * failure detail when it is unhappy.
 */

function IntegrationPathCard({ path, journeyPaths, failureDetail }) {
  return (
    <section className={`lead-detail__group lead-detail__path-card lead-detail__path-card--${path.type}`}>
      <h3>
        <span className="lead-detail__group-icon">
          <ClipboardIcon size={15} />
        </span>
        Integration Path
      </h3>

      {journeyPaths.length > 1 && (
        <div className="lead-detail__journey">
          <span className="lead-detail__journey-label">This lead's journey:</span>
          <div className="lead-detail__journey-chips">
            {journeyPaths.map((p, idx) => (
              <span key={p.id} className="lead-detail__journey-step">
                <PathBadge name={p.id} title={p.message} />
                {idx < journeyPaths.length - 1 && (
                  <ArrowRightIcon size={12} className="lead-detail__journey-arrow" />
                )}
              </span>
            ))}
          </div>
        </div>
      )}

      <div className="lead-detail__path-card-body">
        <PathBadge name={path.id} size="md" className="lead-detail__path-id" />

        <div className="lead-detail__path-card-text">
          <p className="lead-detail__path-card-title">{path.title}</p>

          {path.trigger && path.trigger !== "—" && (
            <p className="lead-detail__path-card-trigger">Trigger source: {path.trigger}</p>
          )}

          <p className="lead-detail__path-card-desc">{path.description}</p>

          {path.outcome && (
            <p className="lead-detail__path-card-outcome">
              <strong>Expected outcome:</strong> {path.outcome}
            </p>
          )}

          {/* The scenario description explains the PATH; this explains why
              THIS lead is on it. Without it an operator sees "Invalid /
              missing data" and still has to guess which field is at fault. */}
          {failureDetail && (
            <p className="lead-detail__path-card-reason">
              <strong>What needs fixing:</strong> {failureDetail}
            </p>
          )}

        </div>
      </div>
    </section>
  );
}

export {
  IntegrationPathCard,
};
