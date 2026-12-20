import type { ActiveAlert, SnapshotBuilding } from "../types";

export type IssueKind = "FIRE" | "SUPPRESSION" | "COMM_LOSS" | "TROUBLE" | "NORMAL";

export function alertKind(state: string, category: string): IssueKind {
  const s = state.toUpperCase();
  const c = category.toUpperCase();
  if (s === "COMM_LOSS") return "COMM_LOSS";
  if (s === "ALARM" && c === "SUPPRESSION") return "SUPPRESSION";
  if (s === "ALARM") return "FIRE";
  if (s === "TROUBL" || s === "SUPERVISORY") return "TROUBLE";
  return "NORMAL";
}

export function priorityRank(kind: IssueKind): number {
  switch (kind) {
    case "FIRE":
      return 1;
    case "SUPPRESSION":
      return 2;
    case "COMM_LOSS":
      return 3;
    case "TROUBLE":
      return 4;
    default:
      return 6;
  }
}

export function buildingKind(b: SnapshotBuilding): IssueKind {
  if (b.active_alerts.some((a) => a.state === "ALARM" && a.category !== "SUPPRESSION")) {
    return "FIRE";
  }
  if (b.active_alerts.some((a) => a.state === "ALARM" && a.category === "SUPPRESSION")) {
    return "SUPPRESSION";
  }
  if (b.comm_status === "COMM_LOSS") {
    return "COMM_LOSS";
  }
  if (b.active_alerts.some((a) => a.state === "TROUBL" || a.state === "SUPERVISORY")) {
    return "TROUBLE";
  }
  return "NORMAL";
}

export function sortBuildingsByPriority(buildings: SnapshotBuilding[]): SnapshotBuilding[] {
  return [...buildings].sort((a, b) => {
    const rankDiff = priorityRank(buildingKind(a)) - priorityRank(buildingKind(b));
    if (rankDiff !== 0) return rankDiff;
    const latestA = a.active_alerts.reduce((m, x) => Math.max(m, x.triggered_at), 0);
    const latestB = b.active_alerts.reduce((m, x) => Math.max(m, x.triggered_at), 0);
    if (latestB !== latestA) return latestB - latestA;
    return a.id - b.id;
  });
}

export function sortAlertsByPriority(alerts: ActiveAlert[]): ActiveAlert[] {
  return [...alerts].sort((a, b) => {
    const r =
      priorityRank(alertKind(a.state, a.category)) -
      priorityRank(alertKind(b.state, b.category));
    if (r !== 0) return r;
    return b.triggered_at - a.triggered_at;
  });
}

export function formatClock(unixSecs: number): string {
  if (!unixSecs) return "--:--:--";
  return new Date(unixSecs * 1000).toLocaleTimeString("en-GB", { hour12: false });
}

export function formatElapsed(unixSecs: number, nowSecs: number): string {
  if (!unixSecs) return "";
  const diff = Math.max(0, Math.floor(nowSecs - unixSecs));
  if (diff < 60) return `${diff}s ago`;
  const m = Math.floor(diff / 60);
  if (m < 60) return `${m}m ${diff % 60}s ago`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m ago`;
}

export function kindLabel(kind: IssueKind): string {
  switch (kind) {
    case "FIRE":
      return "FIRE";
    case "SUPPRESSION":
      return "SUPPRESSION";
    case "COMM_LOSS":
      return "COMM LOSS";
    case "TROUBLE":
      return "TROUBLE";
    default:
      return "NORMAL";
  }
}
