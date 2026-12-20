import { useEffect, useMemo, useRef, useState } from "react";
import { AdminManager } from "./components/AdminManager";
import { MachineModal } from "./components/MachineModal";
import { StatusIcon } from "./components/StatusIcon";
import { SvgFloorMap } from "./components/SvgFloorMap";
import { useFireSocket } from "./hooks/useFireSocket";
import {
  alertKind,
  buildingKind,
  formatClock,
  formatElapsed,
  kindLabel,
  priorityRank,
  sortBuildingsByPriority,
  type IssueKind,
} from "./utils/severity";

export function App() {
  const { connected, buildings, machines, lte, hotlines, events, refreshSnapshot } =
    useFireSocket();

  const [selectedId, setSelectedId] = useState<number>(1);
  const [activeFloorCode, setActiveFloorCode] = useState<string>("L01");
  const [pinned, setPinned] = useState<boolean>(false);
  const [feedMode, setFeedMode] = useState<"active" | "all">("active");
  const [muted, setMuted] = useState<boolean>(false);
  const [adminOpen, setAdminOpen] = useState<boolean>(false);
  const [machinesOpen, setMachinesOpen] = useState<boolean>(false);
  const [nowSecs, setNowSecs] = useState<number>(() => Date.now() / 1000);
  const lastAutoAlertRef = useRef<string>("");

  useEffect(() => {
    const t = window.setInterval(() => setNowSecs(Date.now() / 1000), 1000);
    return () => window.clearInterval(t);
  }, []);

  const sortedBuildings = useMemo(() => sortBuildingsByPriority(buildings), [buildings]);

  const selectedBuilding = useMemo(
    () => buildings.find((b) => b.id === selectedId) ?? sortedBuildings[0],
    [buildings, selectedId, sortedBuildings],
  );

  // Compute global highest-severity issue for the 56px top banner
  const globalStats = useMemo(() => {
    let fire = 0;
    let suppression = 0;
    let commLoss = 0;
    let trouble = 0;
    let panelsOnline = 0;
    let topKind: IssueKind = "NORMAL";
    let topBuildingId: number | null = null;
    let topFloor = "L01";
    let topAddr = "";
    let topBuildingName = "";

    for (const b of sortedBuildings) {
      if (b.comm_status === "ONLINE") panelsOnline++;
      else commLoss++;

      const bk = buildingKind(b);
      if (priorityRank(bk) < priorityRank(topKind)) {
        topKind = bk;
        topBuildingId = b.id;
        topBuildingName = b.display_name;
        const first = b.active_alerts[0];
        topFloor = first?.floor_code || "L01";
        topAddr = first?.panel_address || "";
      }

      for (const a of b.active_alerts) {
        const k = alertKind(a.state, a.category);
        if (k === "FIRE") fire++;
        else if (k === "SUPPRESSION") suppression++;
        else if (k === "TROUBLE") trouble++;
      }
    }

    const pcsOnline = machines.filter((m) => m.status === "ONLINE").length;
    return {
      fire,
      suppression,
      commLoss,
      trouble,
      panelsOnline,
      pcsOnline,
      topKind,
      topBuildingId,
      topFloor,
      topAddr,
      topBuildingName,
    };
  }, [sortedBuildings, machines]);

  // Auto-focus map on newest FIRE/SUPPRESSION alert unless operator pinned the view
  useEffect(() => {
    if (pinned || sortedBuildings.length === 0) return;
    const first = sortedBuildings[0];
    const fk = buildingKind(first);
    if (fk !== "FIRE" && fk !== "SUPPRESSION") return;
    const topAlert = first.active_alerts[0];
    if (!topAlert) return;
    const sig = `${first.id}:${topAlert.panel_address}:${topAlert.triggered_at}`;
    if (sig !== lastAutoAlertRef.current) {
      lastAutoAlertRef.current = sig;
      setSelectedId(first.id);
      if (topAlert.floor_code && topAlert.floor_code !== "UNKNOWN") {
        setActiveFloorCode(topAlert.floor_code);
      }
    }
  }, [sortedBuildings, pinned]);

  const activeFeedItems = useMemo(() => {
    const items: Array<{
      key: string;
      buildingId: number;
      buildingName: string;
      kind: IssueKind;
      title: string;
      floor: string;
      addr: string;
      timestamp: number;
    }> = [];

    for (const b of sortedBuildings) {
      if (b.comm_status === "COMM_LOSS") {
        items.push({
          key: `comm-${b.id}`,
          buildingId: b.id,
          buildingName: b.display_name,
          kind: "COMM_LOSS",
          title: "Panel TCP Communication Lost",
          floor: "PANEL",
          addr: "TCP",
          timestamp: nowSecs,
        });
      }
      for (const a of b.active_alerts) {
        items.push({
          key: `${b.id}-${a.panel_address}`,
          buildingId: b.id,
          buildingName: b.display_name,
          kind: alertKind(a.state, a.category),
          title: a.custom_name,
          floor: a.floor_code,
          addr: a.panel_address,
          timestamp: a.triggered_at,
        });
      }
    }
    items.sort((x, y) => {
      const r = priorityRank(x.kind) - priorityRank(y.kind);
      return r !== 0 ? r : y.timestamp - x.timestamp;
    });
    return items;
  }, [sortedBuildings, nowSecs]);

  const bldgNameMap = useMemo(
    () => new Map(buildings.map((b) => [b.id, b.display_name])),
    [buildings],
  );

  const hotlineDisplay =
    hotlines.length > 0
      ? hotlines.slice(0, 2)
      : [{ id: -1, label: "PCCC", phone_number: "114", is_primary: true }];

  const handleJumpToTopIssue = () => {
    if (globalStats.topBuildingId === null) return;
    setSelectedId(globalStats.topBuildingId);
    if (globalStats.topFloor && globalStats.topFloor !== "UNKNOWN") {
      setActiveFloorCode(globalStats.topFloor);
    }
  };

  return (
    <div className="hmi-shell">
      {/* 56px Top Status Banner */}
      <header className={`hmi-topbar severity-${globalStats.topKind.toLowerCase()}`}>
        <div className="banner-left">
          <StatusIcon kind={globalStats.topKind} size={18} />
          {globalStats.topKind === "NORMAL" ? (
            <span className="banner-text">
              ALL {buildings.length} BUILDINGS NORMAL • {globalStats.panelsOnline}/{buildings.length}{" "}
              PANELS ONLINE • {globalStats.pcsOnline}/{machines.length} PCs ONLINE
            </span>
          ) : (
            <>
              <span className="banner-text">
                [{kindLabel(globalStats.topKind)}
                {globalStats.fire > 0 ? `: ${globalStats.fire}` : ""}]{" "}
                {globalStats.topBuildingName}
                {globalStats.topFloor ? ` — ${globalStats.topFloor}` : ""}
                {globalStats.topAddr ? ` (${globalStats.topAddr})` : ""}
              </span>
              <button type="button" className="jump-btn" onClick={handleJumpToTopIssue}>
                JUMP TO FLOOR
              </button>
            </>
          )}
        </div>

        <div className="topbar-right">
          <span className="topbar-chip mono">
            LTE: {lte.registered ? `${lte.csq ?? "—"}/31` : "OFFLINE"}
          </span>
          {hotlineDisplay.map((h) => (
            <a
              key={h.id}
              className="topbar-chip mono"
              href={/^\+?\d+$/.test(h.phone_number.replace(/\s+/g, "")) ? `tel:${h.phone_number}` : undefined}
            >
              {h.label}: <strong>{h.phone_number}</strong>
            </a>
          ))}
          <span className="topbar-chip mono">{connected ? "WS LIVE" : "RETRYING"}</span>
        </div>
      </header>

      {/* 3-Column Fixed Viewport Body */}
      <div className="hmi-body">
        {/* Left Rail (260px): 5 Buildings Sorted by Issue */}
        <aside className="hmi-rail-left">
          <div className="hmi-card" style={{ flex: 1 }}>
            <div className="rail-section-head">
              <span>{buildings.length} Buildings (Issue-First)</span>
              <span className="mono">{globalStats.panelsOnline}/{buildings.length}</span>
            </div>
            <div className="bldg-list">
              {sortedBuildings.map((b) => {
                const k = buildingKind(b);
                const floors = Array.from(
                  new Set(b.active_alerts.map((a) => a.floor_code).filter((f) => f && f !== "UNKNOWN")),
                );
                return (
                  <button
                    key={b.id}
                    type="button"
                    className={`bldg-item kind-${k.toLowerCase()} ${
                      selectedBuilding?.id === b.id ? "selected" : ""
                    }`}
                    onClick={() => setSelectedId(b.id)}
                  >
                    <div className="bldg-item-top">
                      <span className="bldg-item-name">{b.display_name}</span>
                      <span className={`status-pill kind-${k.toLowerCase()}`}>
                        <StatusIcon kind={k} size={11} />
                        {kindLabel(k)}
                      </span>
                    </div>
                    <div className="bldg-item-meta">
                      <span>{b.active_alerts.length} alert(s)</span>
                      <span className="mono">
                        {b.comm_status === "ONLINE" ? "TCP OK" : "TCP LOST"}
                      </span>
                    </div>
                    {floors.length > 0 && (
                      <div className="floor-tag-row">
                        {floors.map((f) => (
                          <span key={f} className="floor-mini-tag mono">
                            {f}
                          </span>
                        ))}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          <button type="button" className="pc-strip-btn" onClick={() => setMachinesOpen(true)}>
            <div className="pc-strip-head">
              <span>Utility PCs ({globalStats.pcsOnline}/{machines.length})</span>
              <span>Details ›</span>
            </div>
            {machines.length === 0 ? (
              <span className="muted">No heartbeats yet — click to view</span>
            ) : (
              <div className="pc-dots">
                {machines.slice(0, 6).map((m, idx) => (
                  <span
                    key={m.machine_id}
                    className={`pc-dot mono ${m.status !== "ONLINE" ? "offline" : ""}`}
                  >
                    PC-{idx + 1}
                  </span>
                ))}
              </div>
            )}
          </button>
        </aside>

        {/* Center Stage: 2D SVG Floor Plan + Operator Map Editor */}
        <main className="hmi-center">
          <SvgFloorMap
            buildings={sortedBuildings}
            selectedBuilding={selectedBuilding}
            activeFloorCode={activeFloorCode}
            onSelectBuilding={setSelectedId}
            onSelectFloor={setActiveFloorCode}
            pinned={pinned}
            onTogglePin={() => setPinned((p) => !p)}
            nowSecs={nowSecs}
            onSaved={refreshSnapshot}
          />
        </main>

        {/* Right Rail (340px): Live Issue Feed + Mute + Admin */}
        <aside className="hmi-rail-right">
          <div className="hmi-card feed-card">
            <div className="rail-section-head">
              <span>Live Issue Feed</span>
              <div className="row">
                <button
                  type="button"
                  className={`btn btn-sm ${feedMode === "active" ? "btn-active" : ""}`}
                  onClick={() => setFeedMode("active")}
                >
                  Active ({activeFeedItems.length})
                </button>
                <button
                  type="button"
                  className={`btn btn-sm ${feedMode === "all" ? "btn-active" : ""}`}
                  onClick={() => setFeedMode("all")}
                >
                  All Logs
                </button>
              </div>
            </div>

            <div className="feed-scroll">
              {feedMode === "active" ? (
                activeFeedItems.length === 0 ? (
                  <div className="empty-state">All clear. No active alarms or faults.</div>
                ) : (
                  activeFeedItems.map((item) => (
                    <div
                      key={item.key}
                      className={`feed-row kind-${item.kind.toLowerCase()}`}
                      onClick={() => {
                        setSelectedId(item.buildingId);
                        if (item.floor && item.floor !== "UNKNOWN" && item.floor !== "PANEL") {
                          setActiveFloorCode(item.floor);
                        }
                      }}
                    >
                      <div className="feed-row-top">
                        <span className={`status-pill kind-${item.kind.toLowerCase()}`}>
                          <StatusIcon kind={item.kind} size={11} />
                          {kindLabel(item.kind)}
                        </span>
                        <span className="mono muted">{formatElapsed(item.timestamp, nowSecs)}</span>
                      </div>
                      <div className="feed-row-title">{item.title}</div>
                      <div className="feed-row-sub mono">
                        {item.buildingName} • {item.floor} • {item.addr}
                      </div>
                    </div>
                  ))
                )
              ) : events.length === 0 ? (
                <div className="empty-state">No event logs recorded yet.</div>
              ) : (
                events.map((e, idx) => {
                  const k = alertKind(e.state, e.category);
                  return (
                    <div key={`${e.id}-${idx}`} className={`feed-row kind-${k.toLowerCase()}`}>
                      <div className="feed-row-top">
                        <span className={`status-pill kind-${k.toLowerCase()}`}>
                          <StatusIcon kind={k} size={11} />
                          {e.state}
                        </span>
                        <span className="mono muted">{formatClock(e.created_at)}</span>
                      </div>
                      <div className="feed-row-title">{e.message}</div>
                      <div className="feed-row-sub mono">
                        {bldgNameMap.get(e.building_id) ?? `Building ${e.building_id}`}
                        {e.floor_code ? ` • ${e.floor_code}` : ""}
                        {e.panel_address ? ` • ${e.panel_address}` : ""}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          <div className="right-actions">
            <button
              type="button"
              className={`btn ${muted ? "btn-active" : ""}`}
              onClick={() => setMuted((m) => !m)}
            >
              {muted ? "Siren Muted" : "Mute Siren"}
            </button>
            <button type="button" className="btn btn-primary" onClick={() => setAdminOpen(true)}>
              Admin
            </button>
          </div>
        </aside>
      </div>

      {/* Admin Slide-Over Drawer */}
      {adminOpen && (
        <div className="overlay-backdrop" onClick={() => setAdminOpen(false)}>
          <div className="drawer-panel" onClick={(e) => e.stopPropagation()}>
            <div className="drawer-head">
              <h2>Admin Configuration (Read-Only Panel Overlay)</h2>
              <button type="button" className="btn btn-sm" onClick={() => setAdminOpen(false)}>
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

      {/* Utility PC Telemetry Modal */}
      {machinesOpen && (
        <MachineModal
          machines={machines}
          lte={lte}
          onClose={() => setMachinesOpen(false)}
          onChanged={refreshSnapshot}
        />
      )}
    </div>
  );
}
