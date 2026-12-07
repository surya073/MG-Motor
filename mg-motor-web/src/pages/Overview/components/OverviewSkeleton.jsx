import { DashboardSkeleton } from "../../../ui/Skeleton/PageSkeletons";

/**
 * OverviewSkeleton.jsx
 * -----------------------------------------------------------------------
 * Loading placeholder for the Overview dashboard.
 */

function OverviewSkeleton({ isDealer }) {
  return <DashboardSkeleton kpiCount={isDealer ? 7 : 4} />;
}

/* ------------------------------------------------------------------ */
/* Icons — small hand-rolled line icons so we don't add a new         */
/* dependency. Swap for lucide-react etc. later if the project        */
/* adopts one; call sites only care about the `Icon` prop shape.      */
/* ------------------------------------------------------------------ */

export {
  OverviewSkeleton,
};
