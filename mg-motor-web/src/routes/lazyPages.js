import { lazy } from "react";

/**
 * lazyPages.js
 * -----------------------------------------------------------------------
 * Each page is its own JS chunk, so the first load only downloads the code
 * for the page being opened instead of every page (and recharts) at once.
 * prefetchPages() then pulls the remaining chunks in while the browser is
 * idle, so later navigation does not wait on a download.
 */

const loaders = {
  Overview: () => import("../pages/Overview/Overview"),
  DealerListPage: () => import("../pages/Dealers/DealerListPage"),
  DealerCRMConfig: () => import("../pages/Dealers/DealerCRMConfig"),
  LeadExchangePage: () => import("../pages/LeadExchange/LeadExchangePage"),
  MyLeadsPage: () => import("../pages/MyLeads/MyLeadsPage"),
  SyncLogsPage: () => import("../pages/SyncLogs/SyncLogsPage"),
  SettingsPage: () => import("../pages/Settings/SettingsPage"),
  IntegrationsPage: () => import("../pages/Integrations/IntegrationsPage"),
  UserManagementPage: () => import("../pages/UserManagement/UserManagementPage"),
  OnDemandDashboard: () => import("../pages/OnDemandDashboard/OnDemandDashboard"),
};

export const Overview = lazy(loaders.Overview);
export const DealerListPage = lazy(loaders.DealerListPage);
export const DealerCRMConfig = lazy(loaders.DealerCRMConfig);
export const LeadExchangePage = lazy(loaders.LeadExchangePage);
export const MyLeadsPage = lazy(loaders.MyLeadsPage);
export const SyncLogsPage = lazy(loaders.SyncLogsPage);
export const SettingsPage = lazy(loaders.SettingsPage);
export const IntegrationsPage = lazy(loaders.IntegrationsPage);
export const UserManagementPage = lazy(loaders.UserManagementPage);
export const OnDemandDashboard = lazy(loaders.OnDemandDashboard);

/** Loads every page chunk in the background. Returns a cancel function. */
export function prefetchPages() {
  const run = () => Object.values(loaders).forEach((load) => load().catch(() => {}));
  if (typeof window.requestIdleCallback === "function") {
    const id = window.requestIdleCallback(run, { timeout: 4000 });
    return () => window.cancelIdleCallback(id);
  }
  const id = window.setTimeout(run, 2000);
  return () => window.clearTimeout(id);
}
