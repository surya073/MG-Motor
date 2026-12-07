import { Suspense, useEffect } from "react";
import { createHashRouter, Navigate, RouterProvider } from "react-router-dom";
import MainLayout from "../layouts/MainLayout/MainLayout";
import AuthLayout from "../layouts/AuthLayout/AuthLayout";
import ProtectedRoute from "./ProtectedRoute";
import RequireRole from "./RequireRole";
import ScrollToTop from "./ScrollToTop";
import ErrorPage from "../pages/ErrorPage/ErrorPage";
import NotFoundPage from "../pages/NotFoundPage/NotFoundPage";
import LoginPage from "../pages/Login/LoginPage";
import LoadingPage from "../common/LoadingPage/LoadingPage";
import { ROUTES } from "../constants/routes.constants";
import { APP_ROLES } from "../constants/auth.constants";
import {
  DealerListPage,
  DealerCRMConfig,
  LeadExchangePage,
  MyLeadsPage,
  SyncLogsPage,
  SettingsPage,
  IntegrationsPage,
  UserManagementPage,
  OnDemandDashboard,
  Overview,
  prefetchPages,
} from "./lazyPages";

const router = createHashRouter([
  {
    path: "/",
    element: <ScrollToTop />,
    errorElement: <ErrorPage />,
    children: [
      { index: true, element: <Navigate to={ROUTES.DASHBOARD} replace /> },
      {
        element: <AuthLayout />,
        children: [{ path: ROUTES.LOGIN, element: <LoginPage /> }],
      },
      {
        element: <ProtectedRoute />,
        children: [
          {
            element: <MainLayout />,
            children: [
              { path: ROUTES.DASHBOARD, element: <Overview /> },
              { path: ROUTES.SETTINGS, element: <SettingsPage /> },

              // View User has the same page access as Admin/Super Admin here
              // (per explicit request) — every page in this group disables
              // its own mutating controls for that role individually (see
              // each page's isViewUser checks), so this route guard just
              // grants entry; it is not the read/write boundary.
              {
                element: <RequireRole allowedRoles={[APP_ROLES.SUPER_ADMIN, APP_ROLES.ADMIN, APP_ROLES.VIEW_USER]} />,
                children: [
                  { path: ROUTES.DEALERS, element: <DealerListPage /> },
                  { path: ROUTES.DEALER_CRM_CONFIG, element: <DealerCRMConfig /> },
                  { path: ROUTES.LEAD_EXCHANGE, element: <LeadExchangePage /> },
                  // Same component as the list route above — LeadExchangePage
                  // itself decides list vs. detail from the :leadId param, so
                  // a browser refresh on a lead's detail view re-resolves it
                  // from the URL instead of falling back to the list.
                  { path: ROUTES.LEAD_EXCHANGE_DETAIL, element: <LeadExchangePage /> },
                  { path: ROUTES.LOGS, element: <SyncLogsPage /> },
                  { path: ROUTES.INTEGRATIONS, element: <IntegrationsPage /> },
                ],
              },

              {
                element: <RequireRole allowedRoles={[APP_ROLES.DEALER]} />,
                children: [
                  { path: ROUTES.MY_LEADS, element: <MyLeadsPage /> },
                ],
              },

              {
                element: <RequireRole allowedRoles={[APP_ROLES.SUPER_ADMIN]} />,
                children: [
                  { path: ROUTES.USER_MANAGEMENT, element: <UserManagementPage /> },
                ],
              },
            ],
          },

          {
            path: ROUTES.ON_DEMAND_DASHBOARD,
            element: (
              <Suspense fallback={<LoadingPage />}>
                <OnDemandDashboard />
              </Suspense>
            ),
          },
        ],
      },
      { path: "*", element: <NotFoundPage /> },
    ],
  },
]);

export default function AppRoutes() {
  // Pages are split into their own chunks (see lazyPages.js). Once the app is
  // up, fetch the rest in the background so moving between pages stays instant.
  useEffect(() => prefetchPages(), []);
  return <RouterProvider router={router} />;
}