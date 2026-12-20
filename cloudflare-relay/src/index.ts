import { SiteStateDO } from "./state_do";
import type { Env } from "./zalo_zbs";

export { SiteStateDO };

const MAX_SKEW_SECS = 60;

async function verifyHmac(
  secret: string,
  timestamp: string,
  rawBody: string,
  providedHex: string,
): Promise<boolean> {
  const tsNum = Number(timestamp);
  if (!Number.isFinite(tsNum)) return false;
  const nowSecs = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSecs - tsNum) > MAX_SKEW_SECS) return false;

  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuf = await crypto.subtle.sign("HMAC", key, enc.encode(`${timestamp}.${rawBody}`));
  const expectedHex = Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  if (expectedHex.length !== providedHex.length) return false;
  let diff = 0;
  for (let i = 0; i < expectedHex.length; i++) {
    diff |= expectedHex.charCodeAt(i) ^ providedHex.toLowerCase().charCodeAt(i);
  }
  return diff === 0;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const id = env.SITE_STATE.idFromName("primary-site");
    const stub = env.SITE_STATE.get(id);

    if (url.pathname === "/ingest" && request.method === "POST") {
      const timestamp = request.headers.get("X-Timestamp") ?? "";
      const signature = request.headers.get("X-Signature") ?? "";
      const rawBody = await request.text();

      if (!env.HMAC_SECRET || !(await verifyHmac(env.HMAC_SECRET, timestamp, rawBody, signature))) {
        return Response.json({ error: "invalid signature or timestamp skew" }, { status: 401 });
      }
      return stub.fetch("https://do/ingest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: rawBody,
      });
    }

    if (url.pathname === "/ws" || url.pathname === "/state") {
      return stub.fetch(request);
    }

    if (url.pathname === "/healthz") {
      return Response.json({ status: "ok" });
    }

    return new Response("Not Found", { status: 404 });
  },
};
