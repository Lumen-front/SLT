import type { EventLogRow, SnapshotBuilding } from "../types";

interface LiveAlertFeedProps {
  events: EventLogRow[];
  buildings: SnapshotBuilding[];
  selectedBuildingId: number | null;
}

export function LiveAlertFeed({ events, buildings, selectedBuildingId }: LiveAlertFeedProps) {
  const nameMap = new Map(buildings.map((b) => [b.id, b.display_name]));
  const filtered =
    selectedBuildingId === null
      ? events
      : events.filter((e) => e.building_id === selectedBuildingId);

  return (
    <section className="panel">
      <div className="panel-header">
        <h2>Live Event Feed</h2>
        <span className="muted">{filtered.length} recent</span>
      </div>
      <div className="feed-list">
        {filtered.length === 0 ? (
          <div className="empty-state">No events recorded yet. Waiting for N-6000 streams…</div>
        ) : (
          filtered.map((e, idx) => (
            <div key={`${e.id}-${idx}`} className={`feed-item state-${e.state.toLowerCase()} cat-${e.category.toLowerCase()}`}>
              <div className="feed-meta">
                <span className={`badge badge-${e.category.toLowerCase()} badge-state-${e.state.toLowerCase()}`}>
                  {e.state}
                </span>
                <span className="feed-bldg">{nameMap.get(e.building_id) ?? `Building ${e.building_id}`}</span>
                {e.floor_code && <span className="mono tag">{e.floor_code}</span>}
                {e.panel_address && <span className="mono tag">{e.panel_address}</span>}
                <span className="feed-time">{formatTime(e.created_at)}</span>
              </div>
              <div className="feed-msg">{e.message}</div>
              <div className="feed-raw mono">{e.raw_line}</div>
            </div>
          ))
        )}
      </div>
    </section>
  );
}

function formatTime(unixSecs: number): string {
  if (!unixSecs) return "--:--:--";
  return new Date(unixSecs * 1000).toLocaleTimeString();
}
