import { useState } from "react";
import type { SnapshotLte, SnapshotMachine } from "../types";
import { StatusIcon } from "./StatusIcon";

interface MachineModalProps {
  machines: SnapshotMachine[];
  lte: SnapshotLte;
  onClose: () => void;
  onChanged: () => Promise<void>;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function MachineModal({ machines, lte, onClose, onChanged }: MachineModalProps) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");

  const handleShuffle = async () => {
    setBusy(true);
    setNotice("");
    try {
      const res = await fetch("/api/admin/machines/shuffle-reboots", { method: "POST" });
      if (res.ok) {
        setNotice("Assigned non-overlapping reboot weekdays.");
        await onChanged();
      } else {
        setNotice("Failed to shuffle reboot schedule.");
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="overlay-backdrop center" onClick={onClose}>
      <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-head">
          <div>
            <h2>Utility PC Telemetry &amp; Staggered Reboots</h2>
            <span className="muted">
              Viettel LTE Modem: {lte.registered ? `Registered (CSQ ${lte.csq ?? "—"}/31)` : "Offline / Not attached"}
            </span>
          </div>
          <div className="row">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy || machines.length === 0}
              onClick={handleShuffle}
            >
              Shuffle Days
            </button>
            <button type="button" className="btn btn-sm" onClick={onClose}>
              Close
            </button>
          </div>
        </div>
        <div className="drawer-body">
          {notice && <div className="notice">{notice}</div>}
          {machines.length === 0 ? (
            <div className="empty-state">
              No utility PC heartbeats received yet. Desktop agents report to{" "}
              <code className="mono">POST /api/machines/heartbeat</code> every 30s.
            </div>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Machine</th>
                    <th>Status</th>
                    <th>CPU</th>
                    <th>RAM</th>
                    <th>Disk Free</th>
                    <th>Uptime</th>
                    <th>Reboot Day</th>
                  </tr>
                </thead>
                <tbody>
                  {machines.map((m) => {
                    const offline = m.status !== "ONLINE";
                    return (
                      <tr key={m.machine_id}>
                        <td>
                          <strong>{m.display_name}</strong>
                          <div className="muted mono">{m.machine_id}</div>
                        </td>
                        <td>
                          <span className={`status-pill ${offline ? "kind-pc_offline" : "kind-normal"}`}>
                            <StatusIcon kind={offline ? "PC_OFFLINE" : "NORMAL"} size={11} />
                            {offline ? "PC OFFLINE" : "ONLINE"}
                          </span>
                        </td>
                        <td className="mono">{m.cpu_pct !== null ? `${m.cpu_pct.toFixed(1)}%` : "—"}</td>
                        <td className="mono">{m.ram_pct !== null ? `${m.ram_pct.toFixed(1)}%` : "—"}</td>
                        <td className="mono">{m.disk_free_gb !== null ? `${m.disk_free_gb.toFixed(1)} GB` : "—"}</td>
                        <td className="mono">{formatUptime(m.uptime_secs)}</td>
                        <td className="mono">{WEEKDAYS[m.assigned_weekday] ?? `D${m.assigned_weekday}`}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function formatUptime(secs: number | null): string {
  if (secs === null) return "—";
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  return d > 0 ? `${d}d ${h}h` : `${h}h ${m}m`;
}
