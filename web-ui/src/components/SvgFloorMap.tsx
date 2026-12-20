import { useEffect, useMemo, useRef, useState } from "react";
import type { FloorRow, SnapshotBuilding } from "../types";

interface SvgFloorMapProps {
  building: SnapshotBuilding | undefined;
}

const DEFAULT_SVG = `<svg viewBox="0 0 800 420" xmlns="http://www.w3.org/2000/svg">
  <rect x="16" y="16" width="768" height="388" rx="12" fill="#0f172a" stroke="#334155" stroke-width="2" />
  <g id="zone_l01_lobby" class="svg-zone">
    <rect x="44" y="48" width="230" height="150" rx="8" fill="#1e293b" stroke="#475569" stroke-width="2" />
    <text x="159" y="118" text-anchor="middle" fill="#e2e8f0" font-size="16" font-weight="600">Lobby (L01)</text>
    <text x="159" y="142" text-anchor="middle" fill="#94a3b8" font-size="12">zone_l01_lobby</text>
  </g>
  <g id="zone_l01_elec" class="svg-zone">
    <rect x="298" y="48" width="210" height="150" rx="8" fill="#1e293b" stroke="#475569" stroke-width="2" />
    <text x="403" y="118" text-anchor="middle" fill="#e2e8f0" font-size="16" font-weight="600">Electrical Room</text>
    <text x="403" y="142" text-anchor="middle" fill="#94a3b8" font-size="12">zone_l01_elec</text>
  </g>
  <g id="zone_l05_sprinkler" class="svg-zone">
    <rect x="532" y="48" width="224" height="150" rx="8" fill="#1e293b" stroke="#475569" stroke-width="2" />
    <text x="644" y="118" text-anchor="middle" fill="#e2e8f0" font-size="16" font-weight="600">Sprinkler Riser L05</text>
    <text x="644" y="142" text-anchor="middle" fill="#94a3b8" font-size="12">zone_l05_sprinkler</text>
  </g>
  <g id="zone_l05_north" class="svg-zone">
    <rect x="44" y="224" width="340" height="150" rx="8" fill="#1e293b" stroke="#475569" stroke-width="2" />
    <text x="214" y="294" text-anchor="middle" fill="#e2e8f0" font-size="16" font-weight="600">North Corridor (L05)</text>
    <text x="214" y="318" text-anchor="middle" fill="#94a3b8" font-size="12">zone_l05_north</text>
  </g>
  <g id="zone_b1_server" class="svg-zone">
    <rect x="408" y="224" width="348" height="150" rx="8" fill="#1e293b" stroke="#475569" stroke-width="2" />
    <text x="582" y="294" text-anchor="middle" fill="#e2e8f0" font-size="16" font-weight="600">Server Room FM-200 (B1)</text>
    <text x="582" y="318" text-anchor="middle" fill="#94a3b8" font-size="12">zone_b1_server</text>
  </g>
</svg>`;

export function SvgFloorMap({ building }: SvgFloorMapProps) {
  const [floors, setFloors] = useState<FloorRow[]>([]);
  const [activeFloorCode, setActiveFloorCode] = useState<string>("");
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!building) {
      setFloors([]);
      return;
    }
    let cancelled = false;
    fetch(`/api/buildings/${building.id}/floors`)
      .then((res) => (res.ok ? res.json() : []))
      .then((rows: FloorRow[]) => {
        if (cancelled) return;
        setFloors(rows);
        if (rows.length > 0 && !rows.some((f) => f.floor_code === activeFloorCode)) {
          setActiveFloorCode(rows[0].floor_code);
        }
      })
      .catch(() => {
        if (!cancelled) setFloors([]);
      });
    return () => {
      cancelled = true;
    };
  }, [building?.id]);

  const currentFloor = useMemo(
    () => floors.find((f) => f.floor_code === activeFloorCode) ?? floors[0],
    [floors, activeFloorCode],
  );

  const svgMarkup = currentFloor?.svg_content ?? DEFAULT_SVG;

  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    root.querySelectorAll(".zone-active-fire, .zone-active-suppression, .zone-active-trouble").forEach((el) => {
      el.classList.remove("zone-active-fire", "zone-active-suppression", "zone-active-trouble");
    });

    const alerts = building?.active_alerts ?? [];
    for (const alert of alerts) {
      if (!alert.svg_zone_id) continue;
      const el = root.querySelector(`#${CSS.escape(alert.svg_zone_id)}`);
      if (!el) continue;
      if (alert.category === "SUPPRESSION") {
        el.classList.add("zone-active-suppression");
      } else if (alert.state === "ALARM") {
        el.classList.add("zone-active-fire");
      } else {
        el.classList.add("zone-active-trouble");
      }
    }
  }, [building, svgMarkup]);

  return (
    <section className="panel">
      <div className="panel-header">
        <div>
          <h2>2D Floor Map — {building?.display_name ?? "No Building Selected"}</h2>
          <span className="muted">
            {currentFloor ? `${currentFloor.floor_code} (${currentFloor.display_name})` : "Default Schematic (upload floor SVG in Admin)"}
          </span>
        </div>
        {floors.length > 0 && (
          <div className="floor-tabs">
            {floors.map((f) => {
              const count = (building?.active_alerts ?? []).filter((a) => a.floor_code === f.floor_code).length;
              return (
                <button
                  key={f.id}
                  type="button"
                  className={`btn btn-sm ${f.floor_code === currentFloor?.floor_code ? "btn-primary" : ""}`}
                  onClick={() => setActiveFloorCode(f.floor_code)}
                >
                  {f.floor_code}
                  {count > 0 && <span className="floor-alert-dot">{count}</span>}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="map-legend">
        <span className="legend-item"><i className="legend-dot fire" /> Fire Alarm</span>
        <span className="legend-item"><i className="legend-dot suppression" /> Suppression / Waterflow</span>
        <span className="legend-item"><i className="legend-dot trouble" /> Trouble / Supervisory</span>
      </div>

      <div className="svg-stage" ref={containerRef} dangerouslySetInnerHTML={{ __html: svgMarkup }} />

      {building && building.active_alerts.length > 0 && (
        <div className="active-strip">
          {building.active_alerts.map((a) => (
            <div key={a.panel_address} className={`active-pill cat-${a.category.toLowerCase()}`}>
              <strong>{a.state}</strong> {a.custom_name} <span className="mono">({a.panel_address})</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
