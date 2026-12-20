import { useState } from "react";
import type { SnapshotLte, SnapshotMachine } from "../types";

interface MachineHealthProps {
  machines: SnapshotMachine[];
  lte: SnapshotLte;
  onChanged: () => Promise<void>;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function MachineHealth({ machines, lte, onChanged }: MachineHealthProps) {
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
    <section className="panel">
      <div className="panel-header">
        <div>
          <h2>Utility PC Health &amp; Staggered Reboots</h2>
          <span className="muted">
            LTE Modem: {lte.registered ? `Registered (CSQ ${lte.csq ?? "—"})` : "Not attached (Phase 3)"}
          </span>
        </div>
        <button type="button" className="btn btn-primary" disabled={busy || machines.length === 0} onClick={handleShuffle}>
          Shuffle Non-Overlapping Days
        </button>
      </div>

      {notice && <div className="notice">{notice}</div>}

      {machines.length === 0 ? (
        <div className="empty-state">
          No utility PC heartbeats received yet. Desktop agents report to <code className="mono">POST /api/machines/heartbeat</code> every 30s.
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
                <th>Free Disk</th>
                <th>Uptime</th>
                <th>Reboot Day</th>
              </tr>
            </thead>
            <tbody>
              {machines.map((m) => (
                <tr key={m.machine_id}>
                  <td>
                    <strong>{m.display_name}</strong>
                    <div className="muted mono">{m.machine_id}</div>
                  </td>
                  <td>
                    <span className={`badge badge-machine-${m.status.toLowerCase()}`}>{m.status}</span>
                  </td>
                  <td>{m.cpu_pct !== null ? `${m.cpu_pct.toFixed(1)}%` : "—"}</td>
                  <td>{m.ram_pct !== null ? `${m.ram_pct.toFixed(1)}%` : "—"}</td>
                  <td className={m.disk_free_gb !== null && m.disk_free_gb < 10 ? "warn-text" : ""}>
                    {m.disk_free_gb !== null ? `${m.disk_free_gb.toFixed(1)} GB` : "—"}
                  </td>
                  <td>{formatUptime(m.uptime_secs)}</td>
                  <td>
                    <span className="mono tag">{WEEKDAYS[m.assigned_weekday] ?? `D${m.assigned_weekday}`}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function formatUptime(secs: number | null): string {
  if (secs === null) return "—";
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  return d > 0 ? `${d}d ${h}h` : `${h}h ${m}m`;
}
