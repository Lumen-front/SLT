import { useMemo, useState } from "react";
import { AdminManager } from "./components/AdminManager";
import { HotlineBar } from "./components/HotlineBar";
import { LiveAlertFeed } from "./components/LiveAlertFeed";
import { MachineHealth } from "./components/MachineHealth";
import { SvgFloorMap } from "./components/SvgFloorMap";
import { useFireSocket } from "./hooks/useFireSocket";

type Tab = "overview" | "feed" | "machines" | "admin";

export function App() {
  const { connected, buildings, machines, lte, hotlines, events, lastRebootCmd, refreshSnapshot } =
    useFireSocket();
  const [selectedId, setSelectedId] = useState<number>(1);
  const [tab, setTab] = useState<Tab>("overview");

  const selectedBuilding = useMemo(
    () => buildings.find((b) => b.id === selectedId) ?? buildings[0],
    [buildings, selectedId],
  );

  const totalAlerts = buildings.reduce((sum, b) => sum + b.active_alerts.length, 0);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <h1>Multi-Building N-6000 Fire Overlay</h1>
          <div className="brand-sub">
            100% Offline Local Console • Active Alerts: <strong>{totalAlerts}</strong>
          </div>
        </div>
        <div className="topbar-right">
          <span className="readonly-pill">READ-ONLY HARDWARE</span>
          <span className={`conn-pill ${connected ? "online" : "offline"}`}>
            {connected ? "WS LIVE" : "RECONNECTING"}
          </span>
        </div>
      </header>

      <HotlineBar hotlines={hotlines} />

      {lastRebootCmd && (
        <div className="notice" style={{ margin: "0.75rem 1.25rem 0" }}>
          Staggered reboot command issued for <strong className="mono">{lastRebootCmd.target_machine_id}</strong>{" "}
          ({lastRebootCmd.countdown_secs}s countdown{lastRebootCmd.dry_run ? ", DRY RUN" : ""}).
        </div>
      )}

      <main className="content">
        <div className="bldg-grid">
          {buildings.map((b) => (
            <button
              key={b.id}
              type="button"
              className={`bldg-card status-${b.overall_status.toLowerCase()} ${
                selectedBuilding?.id === b.id ? "selected" : ""
              }`}
              onClick={() => setSelectedId(b.id)}
            >
              <div className="bldg-card-top">
                <span className="bldg-name">{b.display_name}</span>
                <span className="mono tag">{b.overall_status}</span>
              </div>
              <div className="bldg-meta">
                <span>Link: {b.comm_status}</span>
                <span>{b.active_alerts.length} alert(s)</span>
              </div>
            </button>
          ))}
        </div>

        <nav className="tabs" aria-label="Dashboard sections">
          <button type="button" className={`tab-btn ${tab === "overview" ? "active" : ""}`} onClick={() => setTab("overview")}>
            Map &amp; Live Feed
          </button>
          <button type="button" className={`tab-btn ${tab === "feed" ? "active" : ""}`} onClick={() => setTab("feed")}>
            Full Event Log
          </button>
          <button type="button" className={`tab-btn ${tab === "machines" ? "active" : ""}`} onClick={() => setTab("machines")}>
            Utility PCs
          </button>
          <button type="button" className={`tab-btn ${tab === "admin" ? "active" : ""}`} onClick={() => setTab("admin")}>
            Admin Config
          </button>
        </nav>

        {tab === "overview" && (
          <div className="main-split">
            <SvgFloorMap building={selectedBuilding} />
            <LiveAlertFeed
              events={events}
              buildings={buildings}
              selectedBuildingId={null}
            />
          </div>
        )}

        {tab === "feed" && (
          <LiveAlertFeed
            events={events}
            buildings={buildings}
            selectedBuildingId={selectedBuilding?.id ?? null}
          />
        )}

        {tab === "machines" && (
          <MachineHealth machines={machines} lte={lte} onChanged={refreshSnapshot} />
        )}

        {tab === "admin" && (
          <AdminManager buildings={buildings} hotlines={hotlines} onChanged={refreshSnapshot} />
        )}
      </main>
    </div>
  );
}
