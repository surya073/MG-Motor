import { CheckCircle2, ChevronDown, X as ClearIcon, Search as SearchIcon } from "lucide-react";
import mgLogo from "../../../assets/images/mg-logo-single.png";
import Badge from "../../../ui/Badge/Badge";
import { ListSkeleton } from "../../../ui/Skeleton/PageSkeletons";
import Skeleton from "../../../ui/Skeleton/Skeleton";
import { PaginationBar } from "./PaginationBar";
import { isDealerConnected } from "./utils";

/**
 * DealerPicker.jsx
 * -----------------------------------------------------------------------
 * Left panel: searchable, filterable list of dealers with their connection
 * status; selecting one loads its integration on the right.
 */

export function DealerPicker({ crm }) {
  const {
    connCounts,
    connFilter,
    dealerPage,
    dealerPageSize,
    dealersLoading,
    expandedDealers,
    filteredDealers,
    handleSelectDealer,
    paginatedDealers,
    search,
    selectedDealer,
    setConnFilter,
    setDealerPage,
    setDealerPageSize,
    setSearch,
    toggleDealerExpand,
  } = crm;
  return (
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
  );
}
