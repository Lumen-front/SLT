import type { MobileBuilding } from "./index";

interface MapPageProps {
  building: MobileBuilding | undefined;
  svgContent: string | null;
  onBack: () => void;
}

export function MapPage({ building, svgContent, onBack }: MapPageProps) {
  return (
    <div style={{ padding: "12px", display: "flex", flexDirection: "column", gap: "10px" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <button
          type="button"
          onClick={onBack}
          style={{
            minHeight: "44px",
            padding: "0 14px",
            borderRadius: "8px",
            border: "1px solid #CBD5E1",
            background: "#FFFFFF",
            fontWeight: 600,
          }}
        >
          ← Back
        </button>
        <strong style={{ fontSize: "16px" }}>{building?.display_name ?? "2D Map"}</strong>
      </div>

      <div
        style={{
          background: "#FFFFFF",
          border: "1px solid #CBD5E1",
          borderRadius: "10px",
          padding: "12px",
          overflowX: "auto",
        }}
      >
        {svgContent ? (
          <div dangerouslySetInnerHTML={{ __html: svgContent }} />
        ) : (
          <div style={{ color: "#64748B", fontSize: "14px", textAlign: "center", padding: "24px 0" }}>
            No 2D floor map uploaded for this building yet.
          </div>
        )}
      </div>
    </div>
  );
}
