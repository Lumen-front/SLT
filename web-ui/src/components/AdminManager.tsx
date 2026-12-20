import { useEffect, useState } from "react";
import type { DeviceRow, SnapshotBuilding, SnapshotHotline } from "../types";

interface AdminManagerProps {
  buildings: SnapshotBuilding[];
  hotlines: SnapshotHotline[];
  onChanged: () => Promise<void>;
}

const SAMPLE_CSV = `panel_address,custom_name,floor_code,svg_zone_id,category
L01D001,Lobby Main Smoke Detector,L01,zone_l01_lobby,FIRE
L01D012,Electrical Room Heat Detector,L01,zone_l01_elec,FIRE
L04D018,Floor 5 North Corridor Smoke,L05,zone_l05_north,FIRE
L07M005,Floor 5 Sprinkler Waterflow Switch,L05,zone_l05_sprinkler,SUPPRESSION
L08M001,Server Room FM-200 Discharge,B1,zone_b1_server,SUPPRESSION`;

export function AdminManager({ buildings, hotlines, onChanged }: AdminManagerProps) {
  const [selectedBldg, setSelectedBldg] = useState<number>(buildings[0]?.id ?? 1);
  const [renameText, setRenameText] = useState("");
  const [csvText, setCsvText] = useState(SAMPLE_CSV);
  const [floorCode, setFloorCode] = useState("L01");
  const [floorName, setFloorName] = useState("Floor 1");
  const [svgText, setSvgText] = useState("");
  const [devices, setDevices] = useState<DeviceRow[]>([]);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState<{
    custom_name: string;
    floor_code: string;
    svg_zone_id: string;
    category: "FIRE" | "SUPPRESSION" | "SYSTEM";
  }>({ custom_name: "", floor_code: "", svg_zone_id: "", category: "FIRE" });
  const [hotlineLabel, setHotlineLabel] = useState("");
  const [hotlinePhone, setHotlinePhone] = useState("");
  const [hotlinePrimary, setHotlinePrimary] = useState(false);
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
    setEditingId(null);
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

  const startEditDevice = (d: DeviceRow) => {
    setEditingId(d.id);
    setEditDraft({
      custom_name: d.custom_name,
      floor_code: d.floor_code,
      svg_zone_id: d.svg_zone_id ?? "",
      category: d.category,
    });
  };

  const handleSaveDevice = async (id: number) => {
    const res = await fetch(`/api/admin/devices/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(editDraft),
    });
    if (res.ok) {
      setStatusMsg("Updated device mapping and broadcasted snapshot.");
      setEditingId(null);
      await loadDevices(selectedBldg);
      await onChanged();
    } else {
      setStatusMsg("Failed to update device.");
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
      await onChanged();
    } else {
      setStatusMsg("Failed to upload SVG.");
    }
  };

  const handleAddHotline = async () => {
    if (!hotlineLabel.trim() || !hotlinePhone.trim()) {
      setStatusMsg("Enter both hotline label and phone number.");
      return;
    }
    const res = await fetch("/api/admin/hotlines", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        label: hotlineLabel.trim(),
        phone_number: hotlinePhone.trim(),
        is_primary: hotlinePrimary,
      }),
    });
    if (res.ok) {
      setHotlineLabel("");
      setHotlinePhone("");
      setHotlinePrimary(false);
      setStatusMsg("Added emergency hotline.");
      await onChanged();
    } else {
      setStatusMsg("Failed to add hotline.");
    }
  };

  const handleDeleteHotline = async (id: number) => {
    const res = await fetch(`/api/admin/hotlines/${id}`, { method: "DELETE" });
    if (res.ok) {
      setStatusMsg("Removed emergency hotline.");
      await onChanged();
    } else {
      setStatusMsg("Failed to remove hotline.");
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
          <h3>Emergency Hotlines</h3>
          <div className="row">
            <input
              className="input"
              value={hotlineLabel}
              onChange={(e) => setHotlineLabel(e.target.value)}
              placeholder="Label (e.g. On-Site Fire Team)"
            />
            <input
              className="input"
              value={hotlinePhone}
              onChange={(e) => setHotlinePhone(e.target.value)}
              placeholder="Phone (e.g. 0901234567)"
            />
          </div>
          <div className="row align-center">
            <label className="check-label">
              <input
                type="checkbox"
                checked={hotlinePrimary}
                onChange={(e) => setHotlinePrimary(e.target.checked)}
              />
              Primary Hotline
            </label>
            <button type="button" className="btn btn-primary" onClick={handleAddHotline}>
              Add Hotline
            </button>
          </div>
          {hotlines.length > 0 && (
            <div className="hotline-admin-list">
              {hotlines.map((h) => (
                <div key={h.id} className="hotline-admin-item">
                  <span>
                    <strong>{h.label}</strong> — <span className="mono">{h.phone_number}</span>
                    {h.is_primary && <span className="badge badge-fire ml-sm">PRIMARY</span>}
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => handleDeleteHotline(h.id)}
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          )}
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
      </div>

      <div className="admin-card" style={{ marginTop: "0.9rem" }}>
        <h3>Mapped Devices ({devices.length})</h3>
        {devices.length === 0 ? (
          <div className="muted">No devices mapped for this building yet. Import a CSV above.</div>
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
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {devices.map((d) =>
                  editingId === d.id ? (
                    <tr key={d.id}>
                      <td className="mono">{d.panel_address}</td>
                      <td>
                        <input
                          className="input input-sm"
                          value={editDraft.custom_name}
                          onChange={(e) => setEditDraft({ ...editDraft, custom_name: e.target.value })}
                        />
                      </td>
                      <td>
                        <input
                          className="input input-sm mono"
                          value={editDraft.floor_code}
                          onChange={(e) => setEditDraft({ ...editDraft, floor_code: e.target.value })}
                        />
                      </td>
                      <td>
                        <input
                          className="input input-sm mono"
                          value={editDraft.svg_zone_id}
                          onChange={(e) => setEditDraft({ ...editDraft, svg_zone_id: e.target.value })}
                        />
                      </td>
                      <td>
                        <select
                          className="input input-sm"
                          value={editDraft.category}
                          onChange={(e) =>
                            setEditDraft({
                              ...editDraft,
                              category: e.target.value as "FIRE" | "SUPPRESSION" | "SYSTEM",
                            })
                          }
                        >
                          <option value="FIRE">FIRE</option>
                          <option value="SUPPRESSION">SUPPRESSION</option>
                          <option value="SYSTEM">SYSTEM</option>
                        </select>
                      </td>
                      <td>
                        <div className="row">
                          <button type="button" className="btn btn-sm btn-primary" onClick={() => handleSaveDevice(d.id)}>
                            Save
                          </button>
                          <button type="button" className="btn btn-sm" onClick={() => setEditingId(null)}>
                            Cancel
                          </button>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    <tr key={d.id}>
                      <td className="mono">{d.panel_address}</td>
                      <td>{d.custom_name}</td>
                      <td className="mono">{d.floor_code}</td>
                      <td className="mono">{d.svg_zone_id ?? "—"}</td>
                      <td>
                        <span className={`badge badge-${d.category.toLowerCase()}`}>{d.category}</span>
                      </td>
                      <td>
                        <button type="button" className="btn btn-sm" onClick={() => startEditDevice(d)}>
                          Edit
                        </button>
                      </td>
                    </tr>
                  ),
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
