import { useEffect, useMemo, useState } from "react";
import { AdminManager } from "./components/AdminManager";
import { MachineModal } from "./components/MachineModal";
import { StatusIcon } from "./components/StatusIcon";
import { useFireSocket } from "./hooks/useFireSocket";
import {
  alertKind,
  buildingKind,
  formatClock,
  formatElapsed,
  kindLabel,
  priorityRank,
  sortAlertsByPriority,
  sortBuildingsByPriority,
  type IssueKind,
} from "./utils/severity";

export function App() {
  const { connected, buildings, machines, lte, hotlines, events, refreshSnapshot } =
    useFireSocket();

  const [selectedBuildingId, setSelectedBuildingId] = useState<number | null>(null);
  const [logsOpen, setLogsOpen] = useState(false);
  const [machinesOpen, setMachinesOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const [nowSecs, setNowSecs] = useState(() => Date.now() / 1000);

  useEffect(() => {
    const t = window.setInterval(() => setNowSecs(Date.now() / 1000), 1000);
    return () => window.clearInterval(t);
  }, []);

  const sortedBuildings = useMemo(() => sortBuildingsByPriority(buildings), [buildings]);
  const selectedBuilding = useMemo(
    () => buildings.find((b) => b.id === selectedBuildingId) ?? null,
    [buildings, selectedBuildingId],
  );

  const summary = useMemo(() => {
    let topKind: IssueKind = "NORMAL";
    let issueBuildingCount = 0;
    let totalAlerts = 0;
    let topText = "";

    for (const b of sortedBuildings) {
      const k = buildingKind(b);
      if (k !== "NORMAL") issueBuildingCount++;
      totalAlerts += b.active_alerts.length;
      if (priorityRank(k) < priorityRank(topKind)) {
        topKind = k;
        const first = sortAlertsByPriority(b.active_alerts)[0];
        topText = first
          ? `${b.display_name} — ${first.custom_name}`
          : `${b.display_name} — Panel connection lost`;
      }
    }

    return { topKind, issueBuildingCount, totalAlerts, topText };
  }, [sortedBuildings]);

  const primaryHotline =
    hotlines.find((h) => h.is_primary) ??
    hotlines[0] ?? { id: -1, label: "Fire Hotline", phone_number: "114", is_primary: true };

  const bldgNameMap = useMemo(
    () => new Map(buildings.map((b) => [b.id, b.display_name])),
    [buildings],
  );

  return (
    <div className="app-page">
      {/* Simple, High-Contrast Top Bar */}
      <header className={`top-header severity-${summary.topKind.toLowerCase()}`}>
        <div className="top-status">
          <StatusIcon kind={summary.topKind} size={22} />
          {summary.topKind === "NORMAL" ? (
            <span>All {buildings.length} buildings normal</span>
          ) : (
            <span>
              {kindLabel(summary.topKind)}: {summary.topText}
            </span>
          )}
        </div>

        <div className="top-actions">
          <a
            className="hotline-link mono"
            href={
              /^\+?\d+$/.test(primaryHotline.phone_number.replace(/\s+/g, ""))
                ? `tel:${primaryHotline.phone_number}`
                : undefined
            }
          >
            {primaryHotline.label}: {primaryHotline.phone_number}
          </a>
          <button type="button" className="header-btn" onClick={() => setLogsOpen(true)}>
            Logs
          </button>
          {machines.length > 0 && (
            <button type="button" className="header-btn" onClick={() => setMachinesOpen(true)}>
              PCs
            </button>
          )}
          <button type="button" className="header-btn" onClick={() => setAdminOpen(true)}>
            Admin
          </button>
        </div>
      </header>

      {/* Spacious Main Content */}
      <main className="main-container">
        {!connected && (
          <div className="conn-banner">
            Live connection lost — trying to reconnect to server…
          </div>
        )}

        <section>
          <p className="section-label">
            Buildings{summary.issueBuildingCount > 0 ? ` — ${summary.issueBuildingCount} need attention` : ""}
          </p>
          <div className="buildings-grid">
            {sortedBuildings.map((b) => {
              const k = buildingKind(b);
              const topAlert = sortAlertsByPriority(b.active_alerts)[0];
              const isNormal = k === "NORMAL";
              return (
                <button
                  key={b.id}
                  type="button"
                  className={`bcard kind-${k.toLowerCase()}`}
                  onClick={() => setSelectedBuildingId(b.id)}
                >
                  <div className="bcard-top">
                    <span className="bcard-name">{b.display_name}</span>
                    <span className={`bcard-status kind-${k.toLowerCase()}`}>
                      <StatusIcon kind={k} size={13} />
                      {kindLabel(k)}
                    </span>
                  </div>

                  {!isNormal && topAlert && (
                    <>
                      <div className="bcard-issue">{topAlert.custom_name}</div>
                      <div className="bcard-sub mono">
                        {topAlert.floor_code !== "UNKNOWN" ? `${topAlert.floor_code} • ` : ""}
                        {topAlert.panel_address} • {formatElapsed(topAlert.triggered_at, nowSecs)}
                        {b.active_alerts.length > 1 ? ` • +${b.active_alerts.length - 1} more` : ""}
                      </div>
                    </>
                  )}

                  {!isNormal && !topAlert && b.comm_status === "COMM_LOSS" && (
                    <div className="bcard-issue">Panel connection lost</div>
                  )}
                </button>
              );
            })}
          </div>
        </section>
      </main>

      {/* Building Detail Drawer (only shown when operator clicks a building) */}
      {selectedBuilding && (
        <div className="overlay-backdrop" onClick={() => setSelectedBuildingId(null)}>
          <div className="drawer-panel" onClick={(e) => e.stopPropagation()}>
            <div className="drawer-head">
              <div>
                <h2>{selectedBuilding.display_name}</h2>
                <span className="muted">
                  Panel link: {selectedBuilding.comm_status === "ONLINE" ? "Connected" : "Lost"}
                </span>
              </div>
              <button
                type="button"
                className="btn"
                onClick={() => setSelectedBuildingId(null)}
              >
                Close
              </button>
            </div>

            <div className="drawer-body">
              {selectedBuilding.active_alerts.length === 0 &&
              selectedBuilding.comm_status === "ONLINE" ? (
                <div className="calm-box">No active issues in {selectedBuilding.display_name}.</div>
              ) : (
                <>
                  {selectedBuilding.comm_status === "COMM_LOSS" && (
                    <div className="detail-alert-card kind-comm_loss">
                      <span className="status-pill kind-comm_loss" style={{ width: "fit-content" }}>
                        <StatusIcon kind="COMM_LOSS" size={12} />
                        COMM LOSS
                      </span>
                      <div className="detail-alert-title">Panel TCP connection lost</div>
                      <div className="detail-alert-meta">
                        Check the Moxa NPort or fiber link for this building.
                      </div>
                    </div>
                  )}

                  {sortAlertsByPriority(selectedBuilding.active_alerts).map((a) => {
                    const k = alertKind(a.state, a.category);
                    return (
                      <div
                        key={a.panel_address}
                        className={`detail-alert-card kind-${k.toLowerCase()}`}
                      >
                        <div className="row" style={{ justifyContent: "space-between" }}>
                          <span className={`status-pill kind-${k.toLowerCase()}`}>
                            <StatusIcon kind={k} size={12} />
                            {kindLabel(k)}
                          </span>
                          <span className="muted mono">
                            {formatElapsed(a.triggered_at, nowSecs)}
                          </span>
                        </div>
                        <div className="detail-alert-title">{a.custom_name}</div>
                        <div className="detail-alert-meta mono">
                          Address: {a.panel_address}
                          {a.floor_code !== "UNKNOWN" ? ` • Floor: ${a.floor_code}` : ""}
                        </div>
                      </div>
                    );
                  })}
                </>
              )}

              <div className="calm-box">
                2D floor maps will appear here once imported in <strong>Admin</strong>.
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Event Logs Drawer (only shown on demand) */}
      {logsOpen && (
        <div className="overlay-backdrop" onClick={() => setLogsOpen(false)}>
          <div className="drawer-panel" onClick={(e) => e.stopPropagation()}>
            <div className="drawer-head">
              <h2>Event History</h2>
              <button type="button" className="btn" onClick={() => setLogsOpen(false)}>
                Close
              </button>
            </div>
            <div className="drawer-body">
              {events.length === 0 ? (
                <div className="calm-box">No events recorded yet.</div>
              ) : (
                events.map((e, idx) => {
                  const k = alertKind(e.state, e.category);
                  return (
                    <div
                      key={`${e.id}-${idx}`}
                      className={`detail-alert-card kind-${k.toLowerCase()}`}
                    >
                      <div className="row" style={{ justifyContent: "space-between" }}>
                        <span className={`status-pill kind-${k.toLowerCase()}`}>
                          <StatusIcon kind={k} size={11} />
                          {e.state}
                        </span>
                        <span className="muted mono">{formatClock(e.created_at)}</span>
                      </div>
                      <div className="detail-alert-title">{e.message}</div>
                      <div className="detail-alert-meta mono">
                        {bldgNameMap.get(e.building_id) ?? `Building ${e.building_id}`}
                        {e.floor_code && e.floor_code !== "UNKNOWN" ? ` • ${e.floor_code}` : ""}
                        {e.panel_address ? ` • ${e.panel_address}` : ""}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Utility PCs Modal (only shown on demand) */}
      {machinesOpen && (
        <MachineModal
          machines={machines}
          lte={lte}
          onClose={() => setMachinesOpen(false)}
          onChanged={refreshSnapshot}
        />
      )}

      {/* Admin Drawer (only shown on demand) */}
      {adminOpen && (
        <div className="overlay-backdrop" onClick={() => setAdminOpen(false)}>
          <div className="drawer-panel" onClick={(e) => e.stopPropagation()}>
            <div className="drawer-head">
              <h2>Admin Settings</h2>
              <button type="button" className="btn" onClick={() => setAdminOpen(false)}>
                Close
              </button>
            </div>
            <div className="drawer-body">
              <AdminManager
                buildings={buildings}
                hotlines={hotlines}
                onChanged={refreshSnapshot}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
