import { useCallback, useEffect, useRef, useState } from "react";
import type {
  EventLogRow,
  PanelEventMessage,
  SnapshotBuilding,
  SnapshotHotline,
  SnapshotLte,
  SnapshotMachine,
  WsPayload,
} from "../types";

export interface FireState {
  connected: boolean;
  buildings: SnapshotBuilding[];
  machines: SnapshotMachine[];
  lte: SnapshotLte;
  hotlines: SnapshotHotline[];
  events: EventLogRow[];
  lastRebootCmd: { target_machine_id: string; countdown_secs: number; dry_run: boolean } | null;
  refreshEvents: () => Promise<void>;
  refreshSnapshot: () => Promise<void>;
}

const EMPTY_LTE: SnapshotLte = { registered: false, csq: null, last_checked_at: null };

export function useFireSocket(): FireState {
  const [connected, setConnected] = useState(false);
  const [buildings, setBuildings] = useState<SnapshotBuilding[]>([]);
  const [machines, setMachines] = useState<SnapshotMachine[]>([]);
  const [lte, setLte] = useState<SnapshotLte>(EMPTY_LTE);
  const [hotlines, setHotlines] = useState<SnapshotHotline[]>([]);
  const [events, setEvents] = useState<EventLogRow[]>([]);
  const [lastRebootCmd, setLastRebootCmd] = useState<FireState["lastRebootCmd"]>(null);
  const nextTempId = useRef(-1);

  const refreshEvents = useCallback(async () => {
    try {
      const res = await fetch("/api/events?limit=100");
      if (res.ok) {
        setEvents((await res.json()) as EventLogRow[]);
      }
    } catch {
      // ignore offline fetch errors during reconnect
    }
  }, []);

  const refreshSnapshot = useCallback(async () => {
    try {
      const res = await fetch("/api/buildings");
      if (res.ok) {
        const snap = (await res.json()) as WsPayload;
        if (snap.type === "SNAPSHOT") {
          setBuildings(snap.buildings);
          setMachines(snap.machines);
          setLte(snap.lte);
          setHotlines(snap.hotlines);
        }
      }
    } catch {
      // ignore offline fetch errors
    }
  }, []);

  const applyPanelEvent = useCallback((ev: PanelEventMessage) => {
    setEvents((prev) => {
      const row: EventLogRow = {
        id: nextTempId.current--,
        building_id: ev.building_id,
        panel_address: ev.panel_address,
        state: ev.state,
        category: ev.category,
        floor_code: ev.floor_code,
        message: ev.custom_name,
        raw_line: ev.raw_line,
        created_at: ev.timestamp,
      };
      return [row, ...prev].slice(0, 150);
    });

    setBuildings((prev) =>
      prev.map((b) => {
        if (b.id !== ev.building_id) return b;
        let comm = b.comm_status;
        let alerts = [...b.active_alerts];

        if (ev.state === "COMM_LOSS") {
          comm = "COMM_LOSS";
        } else if (ev.state === "COMM_RESTORED") {
          comm = "ONLINE";
        } else if (ev.state === "SYSTEM_RESET") {
          alerts = [];
        } else if (ev.state === "CLEAR" && ev.panel_address) {
          alerts = alerts.filter((a) => a.panel_address !== ev.panel_address);
        } else if (ev.panel_address) {
          alerts = alerts.filter((a) => a.panel_address !== ev.panel_address);
          alerts.unshift({
            building_id: ev.building_id,
            panel_address: ev.panel_address,
            state: ev.state,
            category: ev.category,
            floor_code: ev.floor_code,
            custom_name: ev.custom_name,
            svg_zone_id: ev.svg_zone_id,
            raw_line: ev.raw_line,
            triggered_at: ev.timestamp,
          });
        }

        const overall_status = computeOverall(comm, alerts);
        return { ...b, comm_status: comm, active_alerts: alerts, overall_status };
      }),
    );
  }, []);

  useEffect(() => {
    refreshEvents();
    let ws: WebSocket | null = null;
    let timer: number | undefined;
    let closed = false;

    const connect = () => {
      if (closed) return;
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      ws = new WebSocket(`${proto}//${window.location.host}/ws`);
      ws.onopen = () => setConnected(true);
      ws.onclose = () => {
        setConnected(false);
        if (!closed) {
          timer = window.setTimeout(connect, 2000);
        }
      };
      ws.onerror = () => ws?.close();
      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data as string) as WsPayload;
          if (msg.type === "SNAPSHOT") {
            setBuildings(msg.buildings);
            setMachines(msg.machines);
            setLte(msg.lte);
            setHotlines(msg.hotlines);
          } else if (msg.type === "PANEL_EVENT") {
            applyPanelEvent(msg);
          } else if (msg.type === "REBOOT_COMMAND") {
            setLastRebootCmd({
              target_machine_id: msg.target_machine_id,
              countdown_secs: msg.countdown_secs,
              dry_run: msg.dry_run,
            });
          }
        } catch {
          // ignore malformed payload
        }
      };
    };

    connect();
    return () => {
      closed = true;
      if (timer) window.clearTimeout(timer);
      ws?.close();
    };
  }, [applyPanelEvent, refreshEvents]);

  return {
    connected,
    buildings,
    machines,
    lte,
    hotlines,
    events,
    lastRebootCmd,
    refreshEvents,
    refreshSnapshot,
  };
}

function computeOverall(comm: "ONLINE" | "COMM_LOSS", alerts: SnapshotBuilding["active_alerts"]): string {
  if (alerts.some((a) => a.state === "ALARM" && a.category === "FIRE")) return "ALARM";
  if (alerts.some((a) => a.state === "ALARM" && a.category === "SUPPRESSION")) return "SUPPRESSION";
  if (alerts.some((a) => a.state === "SUPERVISORY")) return "SUPERVISORY";
  if (alerts.some((a) => a.state === "TROUBL")) return "TROUBL";
  if (comm === "COMM_LOSS") return "COMM_LOSS";
  return "NORMAL";
}
