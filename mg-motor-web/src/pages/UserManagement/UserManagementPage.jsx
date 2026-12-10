import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { UserPlus, RefreshCw, LayoutGrid, List, Pencil, Check, X as XIcon, ArrowLeft, Mail, CalendarDays, UserCheck, UserX } from "lucide-react";
import { ROUTES } from "../../constants/routes.constants";
import { adminUserService, ADMIN_ROLE_OPTIONS } from "../../services/api/adminUserService";
import { useAuth } from "../../contexts/AuthContext";
import { APP_ROLES } from "../../constants/auth.constants";
import Table from "../../ui/Table/Table";
import Pagination from "../../ui/Pagination/Pagination";
import Badge from "../../ui/Badge/Badge";
import Dropdown from "../../ui/Dropdown/Dropdown";
import Skeleton from "../../ui/Skeleton/Skeleton";
import TableSkeleton from "../../ui/Skeleton/TableSkeleton";
import { Alert, useAlerts } from "../../ui/Alerts/Alerts";
import "../../ui/Skeleton/Skeleton.css";
import "../../ui/Skeleton/TableSkeleton.css";
import "./UserManagementPage.css";

const PAGE_SIZE_OPTIONS = [5, 10, 20, 50];

const STATUS_OPTIONS = [
  { value: "", label: "All statuses" },
  { value: "Invited", label: "Invited" },
  { value: "Active", label: "Active" },
  { value: "Removed", label: "Removed" },
];

const CURRENT_USER_ROLE_LABELS = {
  [APP_ROLES.SUPER_ADMIN]: "Super Admin",
  [APP_ROLES.ADMIN]: "Admin",
  [APP_ROLES.DEALER]: "Dealer",
  [APP_ROLES.VIEW_USER]: "View User",
};

function roleOptionsForDropdown() {
  return ADMIN_ROLE_OPTIONS;
}

function roleLabelFor(roleId) {
  return ADMIN_ROLE_OPTIONS.find((r) => r.value === String(roleId))?.label || "Admin";
}

// invite_status values from backend: 'Invited' | 'Active' | 'Removed'
function statusBadge(status) {
  if (status === "Active") return <Badge tone="active" fixed>Active</Badge>;
  if (status === "Removed") return <Badge tone="neutral" fixed>Removed</Badge>;
  return <Badge tone="pending" fixed>Invited</Badge>;
}

// Which user icon the card's side strip shows for each invite status.
const STATUS_ICONS = { active: UserCheck, invited: UserPlus, removed: UserX };

export default function UserManagementPage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { showAlert } = useAlerts();
  const isSuperAdmin = user?.appRole === APP_ROLES.SUPER_ADMIN;
  const currentEmail = (user?.email_id || "").toLowerCase();

  const currentDisplayName =
    [user?.first_name, user?.last_name].filter(Boolean).join(" ") || user?.email_id || "Your account";
  const currentRoleLabel = CURRENT_USER_ROLE_LABELS[user?.appRole] || "—";

  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [busyId, setBusyId] = useState(null);

  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [inviteRole, setInviteRole] = useState(ADMIN_ROLE_OPTIONS[1].value); // Admin by default
  const [inviting, setInviting] = useState(false);

  const [confirmRemove, setConfirmRemove] = useState(null);

  const [view, setView] = useState("grid"); // "grid" | "list" — grid is default
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [roleFilter, setRoleFilter] = useState("");
  const [pageIndex, setPageIndex] = useState(0);
  const [pageSize, setPageSize] = useState(10);

  // Inline edit state — one row editable at a time.
  const [editingId, setEditingId] = useState(null);
  const [editName, setEditName] = useState("");
  const [editRole, setEditRole] = useState("");
  const [saving, setSaving] = useState(false);

  const load = async ({ silent = false } = {}) => {
    if (silent) setRefreshing(true);
    else setLoading(true);
    setLoadError(null);
    try {
      const { users: result } = await adminUserService.fetchAdminUsers();
      setUsers(result);
    } catch (err) {
      const message = err?.response?.data?.error || "Couldn't load users. Try again.";
      setLoadError(message);
      showAlert("error", message, { title: "Load failed" });
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    if (isSuperAdmin) load();
    else setLoading(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSuperAdmin]);

  const handleInvite = async (e) => {
    e.preventDefault();
    if (!email.trim()) {
      showAlert("warning", "Enter an email address to invite.");
      return;
    }
    setInviting(true);
    try {
      await adminUserService.inviteAdminUser({
        email: email.trim(),
        name: name.trim(),
        role_id: inviteRole,
      });
      showAlert("success", `Invited ${email.trim()} as ${roleLabelFor(inviteRole)}.`);
      setEmail("");
      setName("");
      setInviteRole(ADMIN_ROLE_OPTIONS[1].value);
      await load({ silent: true });
    } catch (err) {
      showAlert("error", err?.response?.data?.error || `Couldn't invite ${email.trim()}. Try again.`, {
        title: "Invite failed",
      });
    } finally {
      setInviting(false);
    }
  };

  const handleResend = async (row) => {
    setBusyId(row.ROWID);
    try {
      await adminUserService.resendAdminUserInvite(row.ROWID);
      showAlert("success", `Sent a new invite to ${row.admin_email}.`);
      await load({ silent: true });
    } catch (err) {
      showAlert(
        "error",
        err?.response?.data?.error || `Couldn't resend the invite to ${row.admin_email}. Try again.`,
        { title: "Resend failed" }
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleRemove = async (row) => {
    setBusyId(row.ROWID);
    try {
      const result = await adminUserService.removeAdminUser(row.ROWID);
      showAlert(
        "success",
        result?.purged
          ? `Removed ${row.admin_email} from the list.`
          : `Removed access for ${row.admin_email}.`
      );
      await load({ silent: true });
    } catch (err) {
      showAlert("error", err?.response?.data?.error || `Couldn't remove ${row.admin_email}. Try again.`, {
        title: "Remove failed",
      });
    } finally {
      setBusyId(null);
      setConfirmRemove(null);
    }
  };

  const startEdit = (row) => {
    setEditingId(row.ROWID);
    setEditName(row.admin_name || "");
    setEditRole(String(row.role_id || ADMIN_ROLE_OPTIONS[1].value));
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditName("");
    setEditRole("");
  };

  const saveEdit = async (row) => {
    setSaving(true);
    try {
      await adminUserService.updateAdminUser(row.ROWID, {
        admin_name: editName.trim(),
        role_id: editRole,
      });
      showAlert("success", `Updated ${row.admin_email}.`);
      cancelEdit();
      await load({ silent: true });
    } catch (err) {
      showAlert("error", err?.response?.data?.error || `Couldn't update ${row.admin_email}. Try again.`, {
        title: "Update failed",
      });
    } finally {
      setSaving(false);
    }
  };

  const isSelf = (row) => (row.admin_email || "").toLowerCase() === currentEmail;

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return users.filter((u) => {
      const matchesSearch =
        !term ||
        [u.admin_name, u.admin_email].filter(Boolean).some((f) => f.toLowerCase().includes(term));
      const matchesStatus = !statusFilter || u.invite_status === statusFilter;
      const matchesRole = !roleFilter || String(u.role_id) === roleFilter;
      return matchesSearch && matchesStatus && matchesRole;
    });
  }, [users, search, statusFilter, roleFilter]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(pageIndex, pageCount - 1);
  const pageRows = filtered.slice(currentPage * pageSize, currentPage * pageSize + pageSize);


  const roleFilterOptions = useMemo(
    () => [{ value: "", label: "All roles" }, ...ADMIN_ROLE_OPTIONS],
    []
  );

  const resetPage = () => setPageIndex(0);

  const handleSearchChange = (value) => {
    setSearch(value);
    resetPage();
  };

  const handleStatusChange = (value) => {
    setStatusFilter(value);
    resetPage();
  };

  const handleRoleChange = (value) => {
    setRoleFilter(value);
    resetPage();
  };

  const handlePageSizeChange = (value) => {
    setPageSize(Number(value));
    resetPage();
  };

  const hasActiveFilters = Boolean(search) || Boolean(statusFilter) || Boolean(roleFilter);

  const clearFilters = () => {
    setSearch("");
    setStatusFilter("");
    setRoleFilter("");
    resetPage();
  };

  // Shared action cell — used by both the table column and the grid card.
  const actionCell = (row) => {
    const self = isSelf(row);

    if (editingId === row.ROWID) {
      return (
        <div className="user-mgmt__edit-actions">
          <button className="user-mgmt__save-btn" onClick={() => saveEdit(row)} disabled={saving}>
            <Check size={14} strokeWidth={2.5} />
            {saving ? "Saving…" : "Save"}
          </button>
          <button className="user-mgmt__cancel-btn" onClick={cancelEdit} disabled={saving}>
            <XIcon size={14} strokeWidth={2.5} />
            Cancel
          </button>
        </div>
      );
    }

    if (row.invite_status === "Removed") {
      return (
        <div className="user-mgmt__row-actions">
          <span className="user-mgmt__removed-note">Access revoked</span>
          <button
            className="user-mgmt__remove-btn"
            onClick={() => setConfirmRemove(row)}
            disabled={busyId === row.ROWID}
            title="Remove this entry from the list"
          >
            Remove
          </button>
        </div>
      );
    }

    return (
      <div className="user-mgmt__row-actions">
        <button className="user-mgmt__edit-btn" onClick={() => startEdit(row)} disabled={busyId === row.ROWID}>
          <Pencil size={13} strokeWidth={2.5} />
          Edit
        </button>

        {row.invite_status === "Invited" && (
          <button
            className="user-mgmt__resend-button"
            onClick={() => handleResend(row)}
            disabled={busyId === row.ROWID}
          >
            {busyId === row.ROWID ? "Sending…" : "Resend"}
          </button>
        )}

        <button
          className="user-mgmt__remove-btn"
          onClick={() => setConfirmRemove(row)}
          disabled={busyId === row.ROWID || self}
          title={self ? "You can't remove your own account" : undefined}
        >
          Remove
        </button>
      </div>
    );
  };

  // Shared name/role cell content for editable state.
  const nameCell = (row) => {
    if (editingId === row.ROWID) {
      return (
        <input
          className="user-mgmt__inline-input"
          value={editName}
          onChange={(e) => setEditName(e.target.value)}
          placeholder="Name"
          autoFocus
        />
      );
    }
    return row.admin_name || "—";
  };

  const roleCell = (row) => {
    const self = isSelf(row);
    if (editingId === row.ROWID) {
      return (
        <Dropdown
          ariaLabel="Select role"
          size="sm"
          value={editRole}
          onChange={setEditRole}
          options={roleOptionsForDropdown()}
          disabled={self}
        />
      );
    }
    return (
      <Badge tone={row.role_id === ADMIN_ROLE_OPTIONS[0].value ? "info" : "neutral"} fixed>
        {row.role_label || roleLabelFor(row.role_id)}
      </Badge>
    );
  };

  const columns = [
    { key: "admin_name", label: "Name", render: nameCell },
    { key: "admin_email", label: "Email" },
    { key: "role", label: "Role", render: roleCell },
    { key: "status", label: "Status", render: (row) => statusBadge(row.invite_status) },
    { key: "invited_at", label: "Invited" },
    { key: "actions", label: "", render: actionCell },
  ];

  if (!isSuperAdmin) {
    return (
      <div className="user-mgmt user-mgmt--denied">
        <p>User Management is only available to Super Admins.</p>
      </div>
    );
  }

  return (
    <div className="user-mgmt">
      <button type="button" className="user-mgmt__back" onClick={() => navigate(ROUTES.SETTINGS)}>
        <ArrowLeft size={15} />
        Back to Settings
      </button>
      <div className="user-mgmt__self-card">
        <div className="user-mgmt__self-avatar">
          {currentDisplayName.charAt(0).toUpperCase()}
        </div>
        <div className="user-mgmt__self-info">
          <div className="user-mgmt__self-name-row">
            <span className="user-mgmt__self-name">{currentDisplayName}</span>
            <span className="user-mgmt__self-badge">You</span>
          </div>
          {user?.email_id && <span className="user-mgmt__self-email">{user.email_id}</span>}
        </div>
        <span className="user-mgmt__self-role">{currentRoleLabel}</span>
      </div>

      {loadError && (
        <Alert variant="error" onClose={() => setLoadError(null)}>
          {loadError}
        </Alert>
      )}

      <form className="user-mgmt__invite-form" onSubmit={handleInvite}>
        <input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="Email to invite (e.g. name@gmail.com)"
          required
        />
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Name (optional)"
        />
        <Dropdown
          ariaLabel="Role for the invited user"
          value={inviteRole}
          onChange={setInviteRole}
          options={roleOptionsForDropdown()}
          disabled={inviting}
        />
        <button type="submit" className="user-mgmt__invite-button" disabled={inviting}>
          <UserPlus size={15} strokeWidth={2.5} />
          {inviting ? "Inviting…" : `Invite ${roleLabelFor(inviteRole)}`}
        </button>
      </form>

      <div className="user-mgmt__toolbar">
        <div className="user-mgmt__search">
          <input
            value={search}
            onChange={(e) => handleSearchChange(e.target.value)}
            placeholder="Search by name or email…"
          />
        </div>

        <Dropdown
          ariaLabel="Filter by status"
          value={statusFilter}
          onChange={handleStatusChange}
          options={STATUS_OPTIONS}
        />

        <Dropdown
          ariaLabel="Filter by role"
          value={roleFilter}
          onChange={handleRoleChange}
          options={roleFilterOptions}
        />

        {hasActiveFilters && (
          <button type="button" className="user-mgmt__clear-filters" onClick={clearFilters}>
            Clear filters
          </button>
        )}

        <div className="user-mgmt__view-toggle" role="group" aria-label="Switch view">
          <button
            type="button"
            className={view === "grid" ? "user-mgmt__view-btn--active" : ""}
            onClick={() => setView("grid")}
            aria-label="Grid view"
            aria-pressed={view === "grid"}
            title="Grid view"
          >
            <LayoutGrid size={16} strokeWidth={2} />
          </button>
          <button
            type="button"
            className={view === "list" ? "user-mgmt__view-btn--active" : ""}
            onClick={() => setView("list")}
            aria-label="List view"
            aria-pressed={view === "list"}
            title="List view"
          >
            <List size={16} strokeWidth={2} />
          </button>
        </div>

        <button
          type="button"
          className="user-mgmt__refresh-btn"
          onClick={() => load({ silent: true })}
          disabled={loading || refreshing}
        >
          <RefreshCw size={16} strokeWidth={2} className={refreshing ? "user-mgmt__refresh-icon--spinning" : ""} />
          {refreshing ? "Refreshing…" : "Refresh"}
        </button>
      </div>

      {view === "list" ? (
        loading ? (
          <TableSkeleton columnCount={columns.length} rowCount={pageSize} />
        ) : (
          <Table columns={columns} rows={pageRows} loading={loading} emptyMessage="No users found" />
        )
      ) : (
        <div className="user-mgmt__grid">
          {loading ? (
            Array.from({ length: pageSize }).map((_, i) => (
              <div key={i} className="user-mgmt__card user-mgmt__card--skeleton">
                <div className="user-mgmt__card-top">
                  <Skeleton width="60%" height={15} />
                  <Skeleton width={70} height={20} radius="var(--radius-full)" />
                </div>
                <Skeleton width="85%" height={12} />
                <Skeleton width={64} height={20} radius="var(--radius-full)" />
                <Skeleton width={90} height={28} radius="var(--radius-md)" />
              </div>
            ))
          ) : pageRows.length === 0 ? (
            <div className="user-mgmt__grid-empty">No users found</div>
          ) : (
            pageRows.map((row) => {
              const statusKey = String(row.invite_status || "Invited").toLowerCase();
              const StatusIcon = STATUS_ICONS[statusKey] || UserPlus;
              return (
                <div
                  key={row.ROWID}
                  className={`user-mgmt__card user-mgmt__card--${statusKey} ${
                    row.invite_status === "Removed" ? "user-mgmt__card--removed" : ""
                  }`}
                >
                  <div className="user-mgmt__card-side">
                    <span className="user-mgmt__card-usericon">
                      <StatusIcon size={30} strokeWidth={1.8} />
                    </span>
                  </div>

                  <div className="user-mgmt__card-main">
                    <div className="user-mgmt__card-top-row">
                      <h3>{nameCell(row)}</h3>
                      {statusBadge(row.invite_status)}
                    </div>

                    <p className="user-mgmt__card-email">
                      <Mail size={13} />
                      <span>{row.admin_email}</span>
                    </p>

                    <div className="user-mgmt__card-chips">
                      <div className="user-mgmt__card-role">{roleCell(row)}</div>
                      <span className="user-mgmt__card-date">
                        <CalendarDays size={13} />
                        {row.invited_at ? `Invited ${row.invited_at.split(" ")[0]}` : "Not invited yet"}
                      </span>
                    </div>

                    <div className="user-mgmt__card-actions">{actionCell(row)}</div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      <Pagination
        page={currentPage + 1}
        pageCount={pageCount}
        total={filtered.length}
        noun="user"
        onPageChange={(p) => setPageIndex(p - 1)}
        pageSize={pageSize}
        pageSizeOptions={PAGE_SIZE_OPTIONS}
        onPageSizeChange={handlePageSizeChange}
      />

      {confirmRemove && (
        <div className="user-mgmt__confirm-backdrop" onClick={() => setConfirmRemove(null)}>
          <div className="user-mgmt__confirm" onClick={(e) => e.stopPropagation()}>
            <h3>
              {confirmRemove.invite_status === "Removed"
                ? `Remove ${confirmRemove.admin_name || confirmRemove.admin_email} from the list?`
                : `Remove ${confirmRemove.admin_name || confirmRemove.admin_email}?`}
            </h3>
            <p>
              {confirmRemove.invite_status === "Removed"
                ? "Their access is already revoked. This clears the entry from the list for good. You can invite them again later."
                : "This deletes their Catalyst account and revokes Admin access immediately. They'll need a fresh invite to sign in again."}
            </p>
            <div className="user-mgmt__confirm-actions">
              <button className="user-mgmt__confirm-cancel" onClick={() => setConfirmRemove(null)}>
                Cancel
              </button>
              <button
                className="user-mgmt__remove-btn"
                onClick={() => handleRemove(confirmRemove)}
                disabled={busyId === confirmRemove.ROWID}
              >
                {busyId === confirmRemove.ROWID
                  ? "Removing…"
                  : confirmRemove.invite_status === "Removed"
                    ? "Remove entry"
                    : "Confirm remove"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}