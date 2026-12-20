import { HotlineCall } from "../components/HotlineCall";

export interface MobileBuilding {
  id: number;
  display_name: string;
  overall_status: string;
  comm_status: string;
  active_alerts: Array<{
    panel_address: string;
    custom_name: string;
    floor_code: string;
    state: string;
    category: string;
  }>;
}

interface StatusPageProps {
  buildings: MobileBuilding[];
  hotlineNumber: string;
  onOpenMap: (buildingId: number) => void;
}

export function StatusPage({ buildings, hotlineNumber, onOpenMap }: StatusPageProps) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "10px", padding: "12px" }}>
      {buildings.map((b) => {
        const isNormal = b.overall_status === "NORMAL";
        const top = b.active_alerts[0];
        return (
          <button
            key={b.id}
            type="button"
            onClick={() => onOpenMap(b.id)}
            style={{
              textAlign: "left",
              minHeight: "48px",
              padding: isNormal ? "12px 14px" : "14px",
              borderRadius: "10px",
              border: isNormal ? "1px solid #CBD5E1" : "2px solid #DC2626",
              background: isNormal ? "#FFFFFF" : "#FEF2F2",
              display: "flex",
              flexDirection: "column",
              gap: "4px",
              cursor: "pointer",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong style={{ fontSize: "16px", color: "#0F172A" }}>{b.display_name}</strong>
              <span
                style={{
                  fontSize: "12px",
                  fontWeight: 700,
                  padding: "2px 8px",
                  borderRadius: "6px",
                  background: isNormal ? "#F1F5F9" : "#DC2626",
                  color: isNormal ? "#334155" : "#FFFFFF",
                }}
              >
                {b.overall_status}
              </span>
            </div>
            {!isNormal && top && (
              <span style={{ fontSize: "14px", color: "#334155" }}>
                {top.custom_name} ({top.floor_code} • {top.panel_address})
              </span>
            )}
          </button>
        );
      })}

      <div style={{ marginTop: "8px" }}>
        <HotlineCall phoneNumber={hotlineNumber} />
      </div>
    </div>
  );
}
