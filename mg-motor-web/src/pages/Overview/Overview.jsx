import { useEffect, useState } from "react";
import { useAuth } from "../../contexts/AuthContext";
import { APP_ROLES } from "../../constants/auth.constants";
import { adminDashboardService } from "../../services/api/adminDashboardService";
import { dealerPortalService } from "../../services/api/dealerPortalService";

import { EmptyPlaceholder, OverviewUiStyles } from "./components/overviewUi";
import { Drawer } from "./components/Drawer";
import { AIAssistantPanel } from "./components/AIAssistantPanel";
import { DealerOverview } from "./components/DealerOverview";
import { AdminOverview } from "./components/AdminOverview";
import { OverviewSkeleton } from "./components/OverviewSkeleton";
// Page CSS after the components, so it wins over their own CSS exactly as before
// the split. It shares the health filter bar styles with the Integrations page.
import "../Integrations/IntegrationsPage.css";
import "./Overview.css";

/**
 * Overview.jsx
 * -----------------------------------------------------------------------
 * The dashboard home page. Loads the dashboard summary (the dealer's own
 * leads for a dealer, the whole exchange for an admin), then shows
 * DealerOverview or AdminOverview, the shared side drawer and the AI
 * assistant. Every section is its own component in ./components.
 */

export default function Overview() {
  const { user } = useAuth();
  const isDealer = user?.appRole === APP_ROLES.DEALER;

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [data, setData] = useState(null);

  const [drawer, setDrawer] = useState({ open: false, title: "", subtitle: "", content: null });
  const openDrawer = (title, subtitle, content) => setDrawer({ open: true, title, subtitle, content });
  const closeDrawer = () => setDrawer((d) => ({ ...d, open: false }));

  useEffect(() => {
    let cancelled = false;

    async function load() {
      setLoading(true);
      setError(null);
      try {
        const result = isDealer
          ? await dealerPortalService.myLeadsSummary()
          : await adminDashboardService.dashboardSummary();
        if (!cancelled) setData(result);
      } catch (err) {
        if (!cancelled) setError(err?.response?.data?.error || "Couldn't load dashboard data.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    load();
    return () => { cancelled = true; };
  }, [isDealer]);

  return (
    <>
      <OverviewUiStyles />
      {loading ? (
        <OverviewSkeleton isDealer={isDealer} />
      ) : error ? (
        <div className="panel-card">
          <EmptyPlaceholder
            icon="alert"
            title="Couldn't load the dashboard"
            hint={error}
          />
        </div>
      ) : (
        <>
          {isDealer ? (
            <DealerOverview summary={data} openDrawer={openDrawer} />
          ) : (
            <AdminOverview data={data} openDrawer={openDrawer} />
          )}
          <Drawer open={drawer.open} onClose={closeDrawer} title={drawer.title} subtitle={drawer.subtitle}>
            {drawer.content}
          </Drawer>
        </>
      )}
      <AIAssistantPanel isDealer={isDealer} />
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Loading skeleton — avoids a layout jump when real data lands       */
/* ------------------------------------------------------------------ */

