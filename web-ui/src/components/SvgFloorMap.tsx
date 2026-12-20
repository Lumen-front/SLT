import { useEffect, useMemo, useRef, useState } from "react";
import type { ActiveAlert, FloorRow, SnapshotBuilding } from "../types";
import { alertKind, formatElapsed, kindLabel, sortAlertsByPriority } from "../utils/severity";
import { StatusIcon } from "./StatusIcon";

interface EditableZone {
  id: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface SvgFloorMapProps {
  buildings: SnapshotBuilding[];
  selectedBuilding: SnapshotBuilding | undefined;
  activeFloorCode: string;
  onSelectBuilding: (id: number) => void;
  onSelectFloor: (floorCode: string) => void;
  pinned: boolean;
  onTogglePin: () => void;
  nowSecs: number;
  onSaved: () => Promise<void>;
}

const DEFAULT_ZONES: EditableZone[] = [
  { id: "zone_l01_lobby", label: "Lobby (L01)", x: 40, y: 40, w: 230, h: 150 },
  { id: "zone_l01_elec", label: "Electrical Room", x: 290, y: 40, w: 210, h: 150 },
  { id: "zone_l05_sprinkler", label: "Sprinkler Riser", x: 520, y: 40, w: 240, h: 150 },
  { id: "zone_l05_north", label: "North Corridor", x: 40, y: 220, w: 340, h: 150 },
  { id: "zone_b1_server", label: "Server Room FM-200", x: 400, y: 220, w: 360, h: 150 },
];

function serializeZonesToSvg(zones: EditableZone[]): string {
  const esc = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const body = zones
    .map(
      (z) =>
        `  <g id="${esc(z.id)}" class="svg-zone">\n` +
        `    <rect x="${z.x}" y="${z.y}" width="${z.w}" height="${z.h}" rx="6" />\n` +
        `    <text x="${z.x + z.w / 2}" y="${z.y + z.h / 2 - 4}" text-anchor="middle" fill="#0F172A" font-size="14" font-weight="700">${esc(z.label)}</text>\n` +
        `    <text x="${z.x + z.w / 2}" y="${z.y + z.h / 2 + 16}" text-anchor="middle" fill="#475569" font-size="12" font-family="monospace">${esc(z.id)}</text>\n` +
        `  </g>`,
    )
    .join("\n");
  return `<svg viewBox="0 0 800 420" xmlns="http://www.w3.org/2000/svg">\n  <rect x="12" y="12" width="776" height="396" rx="10" fill="#FFFFFF" stroke="#94A3B8" stroke-width="2" />\n${body}\n</svg>`;
}

function parseZonesFromSvg(markup: string | null | undefined): EditableZone[] | null {
  if (!markup) return null;
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(markup, "image/svg+xml");
    const groups = Array.from(doc.querySelectorAll("g[id^='zone_']"));
    if (groups.length === 0) return null;
    const parsed: EditableZone[] = [];
    for (const g of groups) {
      const rect = g.querySelector("rect");
      if (!rect) continue;
      const texts = g.querySelectorAll("text");
      parsed.push({
        id: g.id,
        label: texts[0]?.textContent?.trim() || g.id,
        x: Number(rect.getAttribute("x")) || 40,
        y: Number(rect.getAttribute("y")) || 40,
        w: Math.max(60, Number(rect.getAttribute("width")) || 160),
        h: Math.max(50, Number(rect.getAttribute("height")) || 110),
      });
    }
    return parsed.length > 0 ? parsed : null;
  } catch {
    return null;
  }
}

export function SvgFloorMap({
  buildings,
  selectedBuilding,
  activeFloorCode,
  onSelectBuilding,
  onSelectFloor,
  pinned,
  onTogglePin,
  nowSecs,
  onSaved,
}: SvgFloorMapProps) {
  const [floors, setFloors] = useState<FloorRow[]>([]);
  const [editMode, setEditMode] = useState(false);
  const [zones, setZones] = useState<EditableZone[]>(DEFAULT_ZONES);
  const [selectedZoneId, setSelectedZoneId] = useState<string | null>(null);
  const [newFloorCode, setNewFloorCode] = useState("L01");
  const [newFloorName, setNewFloorName] = useState("Floor 1");
  const [snap, setSnap] = useState(true);
  const [saveNotice, setSaveNotice] = useState("");
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const panRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const dragRef = useRef<{ id: string; dx: number; dy: number } | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const customRef = useRef<HTMLDivElement>(null);

  const loadFloors = async (buildingId: number) => {
    try {
      const res = await fetch(`/api/buildings/${buildingId}/floors`);
      if (!res.ok) return;
      const rows = (await res.json()) as FloorRow[];
      setFloors(rows);
      if (rows.length > 0 && !rows.some((f) => f.floor_code === activeFloorCode)) {
        onSelectFloor(rows[0].floor_code);
      }
    } catch {
      setFloors([]);
    }
  };

  useEffect(() => {
    if (!selectedBuilding) return;
    loadFloors(selectedBuilding.id);
  }, [selectedBuilding?.id]);

  const currentFloor = useMemo(
    () => floors.find((f) => f.floor_code === activeFloorCode) ?? floors[0],
    [floors, activeFloorCode],
  );

  // Determine whether the current floor uses structured editable zones or raw custom SVG
  const parsedZones = useMemo(
    () => parseZonesFromSvg(currentFloor?.svg_content),
    [currentFloor?.svg_content],
  );

  useEffect(() => {
    if (parsedZones) {
      setZones(parsedZones);
    } else if (!currentFloor?.svg_content) {
      setZones(DEFAULT_ZONES);
    }
    if (currentFloor) {
      setNewFloorCode(currentFloor.floor_code);
      setNewFloorName(currentFloor.display_name);
    }
  }, [currentFloor?.id, parsedZones]);

  const sortedAlerts = useMemo(
    () => sortAlertsByPriority(selectedBuilding?.active_alerts ?? []),
    [selectedBuilding?.active_alerts],
  );

  const zoneAlertMap = useMemo(() => {
    const map = new Map<string, ActiveAlert>();
    for (const a of sortedAlerts) {
      if (a.svg_zone_id && !map.has(a.svg_zone_id)) {
        map.set(a.svg_zone_id, a);
      }
    }
    return map;
  }, [sortedAlerts]);

  const useRawSvg = !editMode && Boolean(currentFloor?.svg_content) && !parsedZones;

  // Apply CSS classes to raw custom SVGs when not using structured zone editor
  useEffect(() => {
    if (!useRawSvg || !customRef.current) return;
    const root = customRef.current;
    root.querySelectorAll(".zone-fire, .zone-suppression, .zone-trouble, .zone-normal").forEach((el) => {
      el.classList.remove("zone-fire", "zone-suppression", "zone-trouble", "zone-normal");
    });
    root.querySelectorAll("[id^='zone_']").forEach((el) => el.classList.add("zone-normal"));
    for (const [zoneId, alert] of zoneAlertMap.entries()) {
      const el = root.querySelector(`#${CSS.escape(zoneId)}`);
      if (!el) continue;
      el.classList.remove("zone-normal");
      const k = alertKind(alert.state, alert.category);
      if (k === "FIRE") el.classList.add("zone-fire");
      else if (k === "SUPPRESSION") el.classList.add("zone-suppression");
      else if (k === "TROUBLE") el.classList.add("zone-trouble");
    }
  }, [useRawSvg, zoneAlertMap, currentFloor?.svg_content]);

  const unmappedAlerts = useMemo(() => {
    const knownZoneIds = new Set(zones.map((z) => z.id));
    return sortedAlerts.filter((a) => !a.svg_zone_id || (!useRawSvg && !knownZoneIds.has(a.svg_zone_id)));
  }, [sortedAlerts, zones, useRawSvg]);

  const focusedAlert = useMemo(() => {
    if (selectedZoneId && zoneAlertMap.has(selectedZoneId)) {
      return zoneAlertMap.get(selectedZoneId) ?? null;
    }
    return sortedAlerts[0] ?? null;
  }, [selectedZoneId, zoneAlertMap, sortedAlerts]);

  const selectedZone = useMemo(
    () => zones.find((z) => z.id === selectedZoneId) ?? null,
    [zones, selectedZoneId],
  );

  const svgPoint = (clientX: number, clientY: number) => {
    const el = svgRef.current;
    if (!el) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    return {
      x: ((clientX - rect.left) / rect.width) * 800,
      y: ((clientY - rect.top) / rect.height) * 420,
    };
  };

  const handleZonePointerDown = (e: React.PointerEvent, z: EditableZone) => {
    e.stopPropagation();
    setSelectedZoneId(z.id);
    if (editMode) {
      const pt = svgPoint(e.clientX, e.clientY);
      dragRef.current = { id: z.id, dx: pt.x - z.x, dy: pt.y - z.y };
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
    }
  };

  const handleSvgPointerMove = (e: React.PointerEvent) => {
    if (dragRef.current) {
      const pt = svgPoint(e.clientX, e.clientY);
      let nx = pt.x - dragRef.current.dx;
      let ny = pt.y - dragRef.current.dy;
      if (snap) {
        nx = Math.round(nx / 10) * 10;
        ny = Math.round(ny / 10) * 10;
      }
      setZones((prev) =>
        prev.map((z) =>
          z.id === dragRef.current?.id
            ? {
                ...z,
                x: Math.max(16, Math.min(784 - z.w, nx)),
                y: Math.max(16, Math.min(404 - z.h, ny)),
              }
            : z,
        ),
      );
      return;
    }
    if (panRef.current) {
      setPan({
        x: panRef.current.origX + (e.clientX - panRef.current.startX),
        y: panRef.current.origY + (e.clientY - panRef.current.startY),
      });
    }
  };

  const handleSvgPointerUp = () => {
    dragRef.current = null;
    panRef.current = null;
  };

  const handleViewportPointerDown = (e: React.PointerEvent) => {
    if (editMode) return;
    panRef.current = { startX: e.clientX, startY: e.clientY, origX: pan.x, origY: pan.y };
  };

  const handleAddZone = () => {
    const idx = zones.length + 1;
    const id = `zone_b${selectedBuilding?.id ?? 1}_${idx}`;
    setZones((prev) => [...prev, { id, label: `Zone ${idx}`, x: 80, y: 80, w: 180, h: 110 }]);
    setSelectedZoneId(id);
  };

  const handleQuickMapUnmapped = (alert: ActiveAlert) => {
    const id = alert.svg_zone_id || `zone_${alert.panel_address.toLowerCase()}`;
    setZones((prev) => {
      if (prev.some((z) => z.id === id)) return prev;
      return [...prev, { id, label: alert.custom_name, x: 60, y: 60, w: 200, h: 110 }];
    });
    setSelectedZoneId(id);
    setEditMode(true);
    setSaveNotice(`Added zone "${id}" — drag it into place and click Save Floor Map.`);
  };

  const handleSaveFloorMap = async () => {
    if (!selectedBuilding) return;
    const code = newFloorCode.trim().toUpperCase() || "L01";
    const name = newFloorName.trim() || code;
    const svg_content = serializeZonesToSvg(zones);
    const res = await fetch(
      `/api/admin/floors/${selectedBuilding.id}/${encodeURIComponent(code)}/svg`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ display_name: name, svg_content }),
      },
    );
    if (res.ok) {
      setSaveNotice(`Saved floor "${code}" (${zones.length} zones) to SQLite.`);
      await loadFloors(selectedBuilding.id);
      onSelectFloor(code);
      await onSaved();
      setEditMode(false);
    } else {
      setSaveNotice("Failed to save floor map.");
    }
  };

  return (
    <div className="hmi-card map-card">
      {/* Toolbar: Building + Floor Tabs + Edit Toggle */}
      <div className="map-toolbar">
        <div className="map-toolbar-left">
          <select
            className="select"
            aria-label="Active building"
            value={selectedBuilding?.id ?? 1}
            onChange={(e) => onSelectBuilding(Number(e.target.value))}
          >
            {buildings.map((b) => (
              <option key={b.id} value={b.id}>
                {b.display_name}
              </option>
            ))}
          </select>

          {floors.length === 0 ? (
            <button type="button" className="btn btn-sm btn-active">
              {currentFloor?.floor_code ?? "L01"}
            </button>
          ) : (
            floors.map((f) => {
              const fAlerts = (selectedBuilding?.active_alerts ?? []).filter(
                (a) => a.floor_code === f.floor_code,
              );
              const hasFire = fAlerts.some((a) => alertKind(a.state, a.category) === "FIRE");
              const hasSupp = fAlerts.some((a) => alertKind(a.state, a.category) === "SUPPRESSION");
              return (
                <button
                  key={f.id}
                  type="button"
                  className={`btn btn-sm ${f.floor_code === currentFloor?.floor_code ? "btn-active" : ""}`}
                  onClick={() => onSelectFloor(f.floor_code)}
                >
                  {f.floor_code}
                  {(hasFire || hasSupp) && (
                    <span className={`floor-dot ${hasFire ? "" : "suppression"}`} />
                  )}
                </button>
              );
            })
          )}
        </div>

        <div className="map-toolbar-right">
          <button
            type="button"
            className={`btn btn-sm ${editMode ? "btn-primary" : ""}`}
            onClick={() => {
              setEditMode((v) => !v);
              setSaveNotice("");
            }}
          >
            {editMode ? "Exit Editor" : "Edit Map"}
          </button>
          {editMode && (
            <>
              <button type="button" className="btn btn-sm" onClick={handleAddZone}>
                + Zone
              </button>
              <button type="button" className="btn btn-sm btn-primary" onClick={handleSaveFloorMap}>
                Save Floor Map
              </button>
            </>
          )}
        </div>
      </div>

      {saveNotice && (
        <div className="notice" style={{ margin: "0.4rem 0.65rem 0" }}>
          {saveNotice}
        </div>
      )}

      {/* Map Stage */}
      <div className={`map-stage-wrap ${editMode ? "grid-on" : ""}`}>
        {unmappedAlerts.length > 0 && !editMode && (
          <div className="unmapped-chip">
            <StatusIcon kind="FIRE" size={14} />
            <span>
              Unmapped Zone Alert: <span className="mono">{unmappedAlerts[0].panel_address}</span> (
              {unmappedAlerts.length})
            </span>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => handleQuickMapUnmapped(unmappedAlerts[0])}
            >
              Add Zone
            </button>
          </div>
        )}

        <div
          className="map-svg-viewport"
          onPointerDown={handleViewportPointerDown}
          onPointerMove={handleSvgPointerMove}
          onPointerUp={handleSvgPointerUp}
          onPointerLeave={handleSvgPointerUp}
        >
          <div
            style={{
              width: "100%",
              height: "100%",
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              transformOrigin: "center center",
              transition: panRef.current || dragRef.current ? "none" : "transform 0.12s ease",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            {useRawSvg ? (
              <div
                ref={customRef}
                style={{ width: "100%", height: "100%" }}
                dangerouslySetInnerHTML={{ __html: currentFloor?.svg_content ?? "" }}
              />
            ) : (
              <svg ref={svgRef} viewBox="0 0 800 420" xmlns="http://www.w3.org/2000/svg">
                <rect
                  x="12"
                  y="12"
                  width="776"
                  height="396"
                  rx="10"
                  fill="#FFFFFF"
                  stroke="#94A3B8"
                  strokeWidth="2"
                />
                {zones.map((z) => {
                  const alert = zoneAlertMap.get(z.id);
                  const k = alert ? alertKind(alert.state, alert.category) : "NORMAL";
                  const cls =
                    k === "FIRE"
                      ? "zone-fire"
                      : k === "SUPPRESSION"
                        ? "zone-suppression"
                        : k === "TROUBLE"
                          ? "zone-trouble"
                          : "zone-normal";
                  const selCls = selectedZoneId === z.id ? "zone-selected" : "";
                  return (
                    <g
                      key={z.id}
                      id={z.id}
                      className={`svg-zone ${cls} ${selCls}`}
                      style={{ cursor: editMode ? "grab" : "pointer" }}
                      onPointerDown={(e) => handleZonePointerDown(e, z)}
                    >
                      <rect x={z.x} y={z.y} width={z.w} height={z.h} rx="6" />
                      <text
                        x={z.x + z.w / 2}
                        y={z.y + z.h / 2 - 4}
                        textAnchor="middle"
                        fill="#0F172A"
                        fontSize="14"
                        fontWeight="700"
                        pointerEvents="none"
                      >
                        {z.label}
                      </text>
                      <text
                        x={z.x + z.w / 2}
                        y={z.y + z.h / 2 + 16}
                        textAnchor="middle"
                        fill="#475569"
                        fontSize="12"
                        fontFamily="monospace"
                        pointerEvents="none"
                      >
                        {alert ? `${kindLabel(k)} • ${alert.panel_address}` : z.id}
                      </text>
                    </g>
                  );
                })}
              </svg>
            )}
          </div>
        </div>

        {/* Floating Callout Card for Active Zone */}
        {!editMode && focusedAlert && (
          <div
            className={`floating-callout kind-${alertKind(focusedAlert.state, focusedAlert.category).toLowerCase()}`}
          >
            <div className="row" style={{ justifyContent: "space-between", marginBottom: "0.2rem" }}>
              <span
                className={`status-pill kind-${alertKind(focusedAlert.state, focusedAlert.category).toLowerCase()}`}
              >
                <StatusIcon kind={alertKind(focusedAlert.state, focusedAlert.category)} size={12} />
                {kindLabel(alertKind(focusedAlert.state, focusedAlert.category))}
              </span>
              <span className="mono muted">{formatElapsed(focusedAlert.triggered_at, nowSecs)}</span>
            </div>
            <div className="floating-callout-title">{focusedAlert.custom_name}</div>
            <div className="floating-callout-meta mono">
              Addr: {focusedAlert.panel_address} • Floor: {focusedAlert.floor_code}
              {focusedAlert.svg_zone_id ? ` • ${focusedAlert.svg_zone_id}` : " • Unmapped"}
            </div>
          </div>
        )}

        {/* Inline Operator Map Editor Side Panel */}
        {editMode && (
          <aside className="map-editor-side">
            <h3>Floor Settings</h3>
            <div className="editor-grid-2">
              <label className="field-label">
                Floor Code
                <input
                  className="input input-sm mono"
                  value={newFloorCode}
                  onChange={(e) => setNewFloorCode(e.target.value)}
                />
              </label>
              <label className="field-label">
                Display Name
                <input
                  className="input input-sm"
                  value={newFloorName}
                  onChange={(e) => setNewFloorName(e.target.value)}
                />
              </label>
            </div>
            <label className="row muted" style={{ cursor: "pointer" }}>
              <input type="checkbox" checked={snap} onChange={(e) => setSnap(e.target.checked)} />
              Snap drag to 10px grid
            </label>

            <h3 style={{ marginTop: "0.4rem" }}>Selected Zone</h3>
            {!selectedZone ? (
              <div className="muted">Click any zone on the map to move, rename, resize, or delete it.</div>
            ) : (
              <>
                <label className="field-label">
                  Label
                  <input
                    className="input input-sm"
                    value={selectedZone.label}
                    onChange={(e) =>
                      setZones((prev) =>
                        prev.map((z) =>
                          z.id === selectedZone.id ? { ...z, label: e.target.value } : z,
                        ),
                      )
                    }
                  />
                </label>
                <label className="field-label">
                  SVG Zone ID (matches CSV)
                  <input
                    className="input input-sm mono"
                    value={selectedZone.id}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setZones((prev) =>
                        prev.map((z) => (z.id === selectedZone.id ? { ...z, id: nextId } : z)),
                      );
                      setSelectedZoneId(nextId);
                    }}
                  />
                </label>
                <div className="editor-grid-2">
                  <label className="field-label">
                    X
                    <input
                      type="number"
                      className="input input-sm mono"
                      value={selectedZone.x}
                      onChange={(e) =>
                        setZones((prev) =>
                          prev.map((z) =>
                            z.id === selectedZone.id ? { ...z, x: Number(e.target.value) || 0 } : z,
                          ),
                        )
                      }
                    />
                  </label>
                  <label className="field-label">
                    Y
                    <input
                      type="number"
                      className="input input-sm mono"
                      value={selectedZone.y}
                      onChange={(e) =>
                        setZones((prev) =>
                          prev.map((z) =>
                            z.id === selectedZone.id ? { ...z, y: Number(e.target.value) || 0 } : z,
                          ),
                        )
                      }
                    />
                  </label>
                  <label className="field-label">
                    Width
                    <input
                      type="number"
                      min={60}
                      className="input input-sm mono"
                      value={selectedZone.w}
                      onChange={(e) =>
                        setZones((prev) =>
                          prev.map((z) =>
                            z.id === selectedZone.id
                              ? { ...z, w: Math.max(60, Number(e.target.value) || 120) }
                              : z,
                          ),
                        )
                      }
                    />
                  </label>
                  <label className="field-label">
                    Height
                    <input
                      type="number"
                      min={50}
                      className="input input-sm mono"
                      value={selectedZone.h}
                      onChange={(e) =>
                        setZones((prev) =>
                          prev.map((z) =>
                            z.id === selectedZone.id
                              ? { ...z, h: Math.max(50, Number(e.target.value) || 80) }
                              : z,
                          ),
                        )
                      }
                    />
                  </label>
                </div>
                <button
                  type="button"
                  className="btn btn-sm btn-danger"
                  onClick={() => {
                    setZones((prev) => prev.filter((z) => z.id !== selectedZone.id));
                    setSelectedZoneId(null);
                  }}
                >
                  Delete Zone
                </button>
              </>
            )}
          </aside>
        )}
      </div>

      {/* Footer Controls */}
      <div className="map-footer">
        <div className="row">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setZoom((z) => Math.max(0.6, Number((z - 0.2).toFixed(1))))}
          >
            Zoom −
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              setZoom(1);
              setPan({ x: 0, y: 0 });
            }}
          >
            Reset ({Math.round(zoom * 100)}%)
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setZoom((z) => Math.min(2.6, Number((z + 0.2).toFixed(1))))}
          >
            Zoom +
          </button>
          <button
            type="button"
            className={`btn btn-sm ${pinned ? "btn-active" : ""}`}
            onClick={onTogglePin}
          >
            {pinned ? "View Pinned" : "Pin View"}
          </button>
        </div>
        <span className="muted mono">
          {selectedBuilding?.display_name ?? "—"} • {currentFloor?.floor_code ?? "L01"} •{" "}
          {zones.length} zone(s)
        </span>
      </div>
    </div>
  );
}
