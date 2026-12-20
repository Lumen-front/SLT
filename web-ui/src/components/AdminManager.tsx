import { useEffect, useState } from "react";
import type { DeviceRow, SnapshotBuilding } from "../types";

interface AdminManagerProps {
  buildings: SnapshotBuilding[];
  onChanged: () => Promise<void>;
}

const SAMPLE_CSV = `panel_address,custom_name,floor_code,svg_zone_id,category
L01D001,Lobby Main Smoke Detector,L01,zone_l01_lobby,FIRE
L01D012,Electrical Room Heat Detector,L01,zone_l01_elec,FIRE
L04D018,Floor 5 North Corridor Smoke,L05,zone_l05_north,FIRE
L07M005,Floor 5 Sprinkler Waterflow Switch,L05,zone_l05_sprinkler,SUPPRESSION
L08M001,Server Room FM-200 Discharge,B1,zone_b1_server,SUPPRESSION`;

export function AdminManager({ buildings, onChanged }: AdminManagerProps) {
  const [selectedBldg, setSelectedBldg] = useState<number>(buildings[0]?.id ?? 1);
  const [renameText, setRenameText] = useState("");
  const [csvText, setCsvText] = useState(SAMPLE_CSV);
  const [floorCode, setFloorCode] = useState("L01");
  const [floorName, setFloorName] = useState("Floor 1");
  const [svgText, setSvgText] = useState("");
  const [devices, setDevices] = useState<DeviceRow[]>([]);
  const [statusMsg, setStatusMsg] = useState("");

  useEffect(() => {
    const b = buildings.find((x) => x.id === selectedBldg);
    if (b) setRenameText(b.display_name);
  }, [selectedBldg, buildings]);

  const loadDevices = async (buildingId: number) => {
    try {
      const res = await fetch(`/api/devices?building_id=${buildingId}`);
      if (res.ok) setDevices((await res.json()) as DeviceRow[]);
    } catch {
      setDevices([]);
    }
  };

  useEffect(() => {
    loadDevices(selectedBldg);
  }, [selectedBldg]);

  const handleRenameBuilding = async () => {
    const res = await fetch(`/api/admin/buildings/${selectedBldg}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ display_name: renameText }),
    });
    if (res.ok) {
      setStatusMsg(`Renamed Building ${selectedBldg} to "${renameText}".`);
      await onChanged();
    } else {
      setStatusMsg("Failed to rename building.");
    }
  };

  const handleImportCsv = async () => {
    const res = await fetch("/api/admin/devices/import-csv", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ building_id: selectedBldg, csv: csvText }),
    });
    if (res.ok) {
      const data = (await res.json()) as { imported: number };
      setStatusMsg(`Imported ${data.imported} device(s) into Building ${selectedBldg}.`);
      await loadDevices(selectedBldg);
      await onChanged();
    } else {
      setStatusMsg("CSV import failed. Check headers and categories (FIRE, SUPPRESSION, SYSTEM).");
    }
  };

  const handleUploadSvg = async () => {
    if (!svgText.trim()) {
      setStatusMsg("Paste SVG markup before uploading.");
      return;
    }
    const res = await fetch(`/api/admin/floors/${selectedBldg}/${encodeURIComponent(floorCode)}/svg`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ display_name: floorName, svg_content: svgText }),
    });
    if (res.ok) {
      setStatusMsg(`Uploaded SVG for Building ${selectedBldg} / ${floorCode}.`);
    } else {
      setStatusMsg("Failed to upload SVG.");
    }
  };

  return (
    <section className="panel">
      <div className="panel-header">
        <h2>Admin Configuration</h2>
        <select
          className="input"
          value={selectedBldg}
          onChange={(e) => setSelectedBldg(Number(e.target.value))}
          aria-label="Select building"
        >
          {buildings.map((b) => (
            <option key={b.id} value={b.id}>
              {b.id}: {b.display_name}
            </option>
          ))}
        </select>
      </div>

      {statusMsg && <div className="notice">{statusMsg}</div>}

      <div className="admin-grid">
        <div className="admin-card">
          <h3>Rename Building</h3>
          <div className="row">
            <input
              className="input"
              value={renameText}
              onChange={(e) => setRenameText(e.target.value)}
              placeholder="Building display name"
            />
            <button type="button" className="btn btn-primary" onClick={handleRenameBuilding}>
              Save Name
            </button>
          </div>
        </div>

        <div className="admin-card">
          <h3>Import 8-Loop Device CSV</h3>
          <textarea
            className="textarea mono"
            rows={6}
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
          />
          <button type="button" className="btn btn-primary" onClick={handleImportCsv}>
            Import CSV
          </button>
        </div>

        <div className="admin-card">
          <h3>Upload 2D Floor SVG</h3>
          <div className="row">
            <input
              className="input"
              value={floorCode}
              onChange={(e) => setFloorCode(e.target.value)}
              placeholder="Floor code (L01)"
            />
            <input
              className="input"
              value={floorName}
              onChange={(e) => setFloorName(e.target.value)}
              placeholder="Display name"
            />
          </div>
          <textarea
            className="textarea mono"
            rows={5}
            value={svgText}
            onChange={(e) => setSvgText(e.target.value)}
            placeholder='<svg viewBox="0 0 800 400"><rect id="zone_l01_lobby" ... /></svg>'
          />
          <button type="button" className="btn btn-primary" onClick={handleUploadSvg}>
            Upload Floor SVG
          </button>
        </div>

        <div className="admin-card">
          <h3>Mapped Devices ({devices.length})</h3>
          {devices.length === 0 ? (
            <div className="muted">No devices mapped for this building yet.</div>
          ) : (
            <div className="table-wrap compact">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Address</th>
                    <th>Name</th>
                    <th>Floor</th>
                    <th>Zone ID</th>
                    <th>Category</th>
                  </tr>
                </thead>
                <tbody>
                  {devices.map((d) => (
                    <tr key={d.id}>
                      <td className="mono">{d.panel_address}</td>
                      <td>{d.custom_name}</td>
                      <td className="mono">{d.floor_code}</td>
                      <td className="mono">{d.svg_zone_id ?? "—"}</td>
                      <td>
                        <span className={`badge badge-${d.category.toLowerCase()}`}>{d.category}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
