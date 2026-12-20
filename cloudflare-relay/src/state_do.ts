import { dispatchZaloAlert, type Env, type IngestPayload } from "./zalo_zbs";

const SITE_OFFLINE_MS = 3 * 60 * 1000;

export class SiteStateDO implements DurableObject {
  private readonly ctx: DurableObjectState;
  private readonly env: Env;

  constructor(ctx: DurableObjectState, env: Env) {
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/ws" && request.headers.get("Upgrade") === "websocket") {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);

      const snapshot = await this.ctx.storage.get<Record<string, unknown>>("latest_state");
      if (snapshot) {
        server.send(JSON.stringify(snapshot));
      }
      return new Response(null, { status: 101, webSocket: client });
    }

    if (url.pathname === "/ingest" && request.method === "POST") {
      const payload = (await request.json()) as IngestPayload;
      const now = Date.now();
      await this.ctx.storage.put("last_seen_at", now);
      await this.ctx.storage.put("site_status", "ONLINE");
      await this.ctx.storage.setAlarm(now + SITE_OFFLINE_MS);

      if (payload.type === "STATE_SYNC") {
        await this.ctx.storage.put("latest_state", payload);
      }

      const encoded = JSON.stringify(payload);
      for (const ws of this.ctx.getWebSockets()) {
        try {
          ws.send(encoded);
        } catch {
          // ignore closed socket
        }
      }

      if (
        payload.type === "DAILY_REPORT" ||
        (payload.type === "PANEL_EVENT" &&
          (payload.state === "ALARM" || payload.state === "COMM_LOSS"))
      ) {
        await dispatchZaloAlert(this.env, payload);
      }

      return Response.json({ ok: true, site_status: "ONLINE" });
    }

    if (url.pathname === "/state" && request.method === "GET") {
      const latest_state = await this.ctx.storage.get("latest_state");
      const site_status = (await this.ctx.storage.get<string>("site_status")) ?? "UNKNOWN";
      const last_seen_at = await this.ctx.storage.get<number>("last_seen_at");
      return Response.json({ site_status, last_seen_at, latest_state });
    }

    return new Response("Not Found", { status: 404 });
  }

  async alarm(): Promise<void> {
    const lastSeen = (await this.ctx.storage.get<number>("last_seen_at")) ?? 0;
    if (Date.now() - lastSeen >= SITE_OFFLINE_MS) {
      await this.ctx.storage.put("site_status", "SITE_OFFLINE");
      const offlineMsg: IngestPayload = {
        type: "PANEL_EVENT",
        state: "SITE_OFFLINE",
        category: "SYSTEM",
        custom_name: "Site Manager PC has not reported in >3 minutes",
        timestamp: Math.floor(Date.now() / 1000),
      };
      const encoded = JSON.stringify(offlineMsg);
      for (const ws of this.ctx.getWebSockets()) {
        try {
          ws.send(encoded);
        } catch {
          // ignore closed socket
        }
      }
      await dispatchZaloAlert(this.env, offlineMsg);
    }
  }

  webSocketClose(_ws: WebSocket): void {
    // Hibernation cleanup handled automatically by Durable Object runtime
  }
}
