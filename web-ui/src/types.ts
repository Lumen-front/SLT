export type CommStatus = "ONLINE" | "COMM_LOSS";
export type AlertCategory = "FIRE" | "SUPPRESSION" | "SYSTEM" | "UNPARSED";

export interface ActiveAlert {
  building_id: number;
  panel_address: string;
  state: string;
  category: string;
  floor_code: string;
  custom_name: string;
  svg_zone_id: string | null;
  raw_line: string;
  triggered_at: number;
}

export interface SnapshotBuilding {
  id: number;
  display_name: string;
  comm_status: CommStatus;
  overall_status: string;
  active_alerts: ActiveAlert[];
}

export interface SnapshotMachine {
  machine_id: string;
  display_name: string;
  status: string;
  cpu_pct: number | null;
  ram_pct: number | null;
  disk_free_gb: number | null;
  uptime_secs: number | null;
  assigned_weekday: number;
}

export interface SnapshotLte {
  registered: boolean;
  csq: number | null;
  last_checked_at: number | null;
}

export interface SnapshotHotline {
  id: number;
  label: string;
  phone_number: string;
  is_primary: boolean;
}

export interface SnapshotMessage {
  type: "SNAPSHOT";
  buildings: SnapshotBuilding[];
  machines: SnapshotMachine[];
  lte: SnapshotLte;
  hotlines: SnapshotHotline[];
}

export interface PanelEventMessage {
  type: "PANEL_EVENT";
  building_id: number;
  state: string;
  category: string;
  floor_code: string;
  svg_zone_id: string | null;
  panel_address: string | null;
  custom_name: string;
  raw_line: string;
  timestamp: number;
}

export interface RebootCommandMessage {
  type: "REBOOT_COMMAND";
  target_machine_id: string;
  countdown_secs: number;
  dry_run: boolean;
}

export type WsPayload = SnapshotMessage | PanelEventMessage | RebootCommandMessage;

export interface EventLogRow {
  id: number;
  building_id: number;
  panel_address: string | null;
  state: string;
  category: string;
  floor_code: string | null;
  message: string;
  raw_line: string;
  created_at: number;
}

export interface FloorRow {
  id: number;
  building_id: number;
  floor_code: string;
  display_name: string;
  svg_content: string | null;
}

export interface DeviceRow {
  id: number;
  building_id: number;
  panel_address: string;
  custom_name: string;
  floor_code: string;
  svg_zone_id: string | null;
  category: "FIRE" | "SUPPRESSION" | "SYSTEM";
}
