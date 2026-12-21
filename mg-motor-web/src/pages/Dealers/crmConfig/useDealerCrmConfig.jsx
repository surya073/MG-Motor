import { useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  AlertTriangle,
} from "lucide-react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { APP_ROLES } from "../../../constants/auth.constants";
import { useAuth } from "../../../contexts/AuthContext";
import { adminDashboardService } from "../../../services/api/adminDashboardService";
import { dealerCrmIntegrationService } from "../../../services/api/dealerCrmIntegrationService";
import { useAlerts } from "../../../ui/Alerts/Alerts";
import Badge from "../../../ui/Badge/Badge";
import PathBadge from "../../../ui/PathBadge/PathBadge";
import {
  AU008_VERIFIED_STATUS_MAPPINGS,
  AUTOPLAY_BASE_URL,
  AUTOPLAY_DEFAULT_FIELD_MAPPINGS,
  AUTOPLAY_DEFAULT_STATUS_MAPPINGS,
  INDIQATOR_BASE_URL,
  INDIQATOR_DEFAULT_FIELD_MAPPINGS,
  STAR_AUTO_BASE_URL,
  STAR_AUTO_CREATE_PATH,
  STAR_AUTO_UPDATE_PATH,
  STAR_AUTO_DEFAULT_FIELD_MAPPINGS,
  STAR_AUTO_DEFAULT_STATUS_MAPPINGS,
  DIGITAL_DEALER_CREATE_PATH,
  DIGITAL_DEALER_UPDATE_PATH,
  DIGITAL_DEALER_DEFAULT_FIELD_MAPPINGS,
  DIGITAL_DEALER_DEFAULT_STATUS_MAPPINGS,
  CONNECTED_STATUSES,
  DEALER_STUDIO_DEFAULT_FIELD_MAPPINGS,
  DEALER_STUDIO_DEFAULT_STATUS_MAPPINGS,
  DEFAULT_FIELD_MAPPINGS,
  DEFAULT_STATUS_MAPPINGS,
  EMPTY_CONFIG,
  FUSION_DEFAULT_FIELD_MAPPINGS,
  FUSION_DEFAULT_STATUS_MAPPINGS,
  OUR_FIELD_OPTIONS,
  humanizeFieldName,
} from "./constants";
import { classifyDealerLog, logStatusBadge } from "./dealerLogs";
import {
  isDealerConnected,
  isPushOn,
  paginate,
} from "./utils";

/**
 * useDealerCrmConfig.jsx
 * -----------------------------------------------------------------------
 * All state and behaviour of the Dealer CRM configuration page: the dealer
 * list, the selected dealer's connection, field / status mappings, push
 * settings, activity log, and every save / test / sync action. The page
 * component (DealerCRMConfig.jsx) only renders what this returns.
 */
export function useDealerCrmConfig() {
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
      if (key === "crm_type" && value === "DIGITAL_DEALER") {
        // Digital Dealer: API key in X-API-Key; POST /api/v1/leads/ingest, PATCH
        // /api/v1/leads/reference/{mgLeadId}. The base URL comes with the key.
        return {
          ...prev,
          crm_type: value,
          auth_type: "API_KEY",
          create_lead_endpoint: DIGITAL_DEALER_CREATE_PATH,
          update_lead_endpoint: DIGITAL_DEALER_UPDATE_PATH,
          http_method: "POST",
          update_http_method: "PATCH",
        };
      }
      if (key === "crm_type" && value === "STAR_AUTO") {
        // Star Auto: API key in X-API-Key; POST .../dealers/{dealerCode}/leads, PATCH
        // .../leads/{mgLeadId} (the backend builds the update path from the create one).
        return {
          ...prev,
          crm_type: value,
          auth_type: "API_KEY",
          base_url: prev.base_url || STAR_AUTO_BASE_URL,
          create_lead_endpoint: STAR_AUTO_CREATE_PATH,
          update_lead_endpoint: STAR_AUTO_UPDATE_PATH,
          http_method: "POST",
          update_http_method: "PATCH",
        };
      }
      if (key === "crm_type" && value === "INDIQATOR") {
        // Indiqator: OAuth client credentials, POST /api/leads. It has no update
        // API, so the update path is never used.
        return {
          ...prev,
          crm_type: value,
          base_url: prev.base_url || INDIQATOR_BASE_URL,
          create_lead_endpoint: "/api/leads",
          update_lead_endpoint: "",
          http_method: "POST",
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

  const applyIndiqatorDefaultFieldMap = () => {
    setSaveSuccess(false);
    setFieldMappings(INDIQATOR_DEFAULT_FIELD_MAPPINGS.map((mapping) => ({ ...mapping })));
    setEditingFieldRows(new Set());
  };

  const applyStarAutoDefaultFieldMap = () => {
    setSaveSuccess(false);
    setFieldMappings(STAR_AUTO_DEFAULT_FIELD_MAPPINGS.map((mapping) => ({ ...mapping })));
    setEditingFieldRows(new Set());
  };

  const applyDigitalDealerDefaultFieldMap = () => {
    setSaveSuccess(false);
    setFieldMappings(DIGITAL_DEALER_DEFAULT_FIELD_MAPPINGS.map((mapping) => ({ ...mapping })));
    setEditingFieldRows(new Set());
  };

  const applyDigitalDealerDefaultStatusMap = () => {
    setSaveSuccess(false);
    setStatusMappings(DIGITAL_DEALER_DEFAULT_STATUS_MAPPINGS.map((mapping) => ({ ...mapping })));
    setEditingStatusRows(new Set());
  };

  const applyStarAutoDefaultStatusMap = () => {
    setSaveSuccess(false);
    setStatusMappings(STAR_AUTO_DEFAULT_STATUS_MAPPINGS.map((mapping) => ({ ...mapping })));
    setEditingStatusRows(new Set());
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
        // Indiqator uses the same Client ID / Client Secret inputs as AutoPlay.
        indiqator_client_id: config.crm_type === "INDIQATOR" ? autoplayClientId.trim() || undefined : undefined,
        indiqator_client_secret: config.crm_type === "INDIQATOR" ? autoplayClientSecret.trim() || undefined : undefined,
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
        indiqator_department_id: "Indiqator department ID",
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
  const isIndiqator = config.crm_type === "INDIQATOR";
  const isStarAuto = config.crm_type === "STAR_AUTO";
  const isDigitalDealer = config.crm_type === "DIGITAL_DEALER";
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

  return {
    activeLogDetail,
    addFieldMapping,
    addStatusMapping,
    applyAutoPlayDefaultFieldMap,
    applyAutoPlayDefaultStatusMap,
    applyIndiqatorDefaultFieldMap,
    applyStarAutoDefaultFieldMap,
    applyStarAutoDefaultStatusMap,
    applyDigitalDealerDefaultFieldMap,
    applyDigitalDealerDefaultStatusMap,
    applyDealerStudioDefaultFieldMap,
    applyDealerStudioDefaultStatusMap,
    applyFusionDefaultFieldMap,
    applyFusionDefaultStatusMap,
    applyVerifiedAu008StatusMap,
    autoplayClientId,
    autoplayClientSecret,
    cancelConnectionEdit,
    closeWebhookInfo,
    config,
    configLoading,
    confirmPushOn,
    confirmRemoveConnection,
    connCounts,
    connFilter,
    copyText,
    credentialValue,
    dealerPage,
    dealerPageSize,
    dealersLoading,
    editingConnection,
    expandedDealers,
    fieldMappings,
    filteredDealers,
    fusionAccessKey,
    fusionSecretKey,
    fusionSigningSecret,
    genericCredentialLabel,
    handleConfigChange,
    handleFieldMappingChange,
    handlePushToggle,
    handleRefreshStatusPicklist,
    handleRegisterWebhook,
    handleSaveConnection,
    handleSaveMappings,
    handleSelectDealer,
    handleStatusMappingChange,
    handleStatusMappingDirection,
    handleTabChange,
    handleTestConnection,
    hasStoredCredential,
    hasWebhookSigningSecret,
    isAutoPlay,
    isIndiqator,
    isStarAuto,
    isDigitalDealer,
    isConnectionDirty,
    isConnectionVerified,
    isDealerStudio,
    isExternalCrm,
    isFieldRowSaved,
    isFusionSd,
    isStatusRowSaved,
    isTopConnected,
    isViewUser,
    isZohoCrm,
    logColumns,
    logs,
    logsLoading,
    logsPage,
    logsPageSize,
    mappingsLocked,
    navigate,
    oauthClientId,
    oauthClientSecret,
    oauthRefreshToken,
    openRemoveDialog,
    openWebhookInfo,
    ourFieldLabel,
    ourStatusLabel,
    paginatedDealers,
    paginatedLogs,
    picklistRefreshing,
    pushBusy,
    pushChoice,
    pushDialog,
    removeBusy,
    removeDialogOpen,
    removeFieldMapping,
    removeStatusMapping,
    resetCredentialInputs,
    saveButtonContent,
    saveSuccess,
    saving,
    search,
    selectedDealer,
    setActiveLogDetail,
    setAutoplayClientId,
    setAutoplayClientSecret,
    setConnFilter,
    setCredentialValue,
    setDealerPage,
    setDealerPageSize,
    setEditingConnection,
    setEditingCredentials,
    setFusionAccessKey,
    setFusionSecretKey,
    setFusionSigningSecret,
    setLogsPage,
    setLogsPageSize,
    setOauthClientId,
    setOauthClientSecret,
    setOauthRefreshToken,
    setPushChoice,
    setPushDialog,
    setRemoveDialogOpen,
    setSearch,
    setShowWebhookSecret,
    showConnectionSummary,
    showMaskedCredentials,
    showWebhookSecret,
    startEditingFieldMapping,
    startEditingStatusMapping,
    statusMappings,
    statusOptionsFor,
    stepCompleted,
    tab,
    testResult,
    testing,
    toggleDealerExpand,
    viewOnlyTitle,
    webhookInfo,
    webhookInfoLoading,
    webhookInfoOpen,
    webhookRegistering,
  };
}
