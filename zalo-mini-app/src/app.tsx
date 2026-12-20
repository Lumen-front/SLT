import { useEffect, useState } from "react";
import { StatusPage, type MobileBuilding } from "./pages/index";
import { MapPage } from "./pages/map";

const WORKER_WSS_URL = "wss://fire-relay.your-subdomain.workers.dev/ws";

export function App() {
  const [buildings, setBuildings] = useState<MobileBuilding[]>([]);
  const [tab, setTab] = useState<"status" | "map">("status");
  const [selectedId, setSelectedId] = useState<number>(1);
  const [hotlineNumber, setHotlineNumber] = useState<string>("114");

  useEffect(() => {
    let ws: WebSocket | null = null;
    try {
      ws = new WebSocket(WORKER_WSS_URL);
      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data as string) as {
            type?: string;
            buildings?: MobileBuilding[];
            hotlines?: Array<{ phone_number: string; is_primary?: boolean }>;
          };
          if (msg.buildings) setBuildings(msg.buildings);
          const primary = msg.hotlines?.find((h) => h.is_primary) ?? msg.hotlines?.[0];
          if (primary?.phone_number) setHotlineNumber(primary.phone_number);
        } catch {
          // ignore malformed payload
        }
      };
    } catch {
      // ignore offline preview errors
    }
    return () => ws?.close();
  }, []);

  const selected = buildings.find((b) => b.id === selectedId);

  return (
    <div style={{ minHeight: "100vh", background: "#F1F5F9", fontFamily: "system-ui, sans-serif" }}>
      {tab === "status" ? (
        <StatusPage
          buildings={buildings}
          hotlineNumber={hotlineNumber}
          onOpenMap={(id) => {
            setSelectedId(id);
            setTab("map");
          }}
        />
      ) : (
        <MapPage building={selected} svgContent={null} onBack={() => setTab("status")} />
      )}
    </div>
  );
}
