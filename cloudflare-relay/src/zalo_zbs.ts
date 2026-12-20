export interface Env {
  SITE_STATE: DurableObjectNamespace;
  HMAC_SECRET: string;
  ZALO_OA_ACCESS_TOKEN?: string;
  ZALO_ZBS_TEMPLATE_ID?: string;
  ZALO_RECIPIENT_IDS?: string;
  ZALO_MINI_APP_URL?: string;
}

export interface IngestPayload {
  type: "HEARTBEAT" | "PANEL_EVENT" | "STATE_SYNC" | "DAILY_REPORT";
  timestamp?: number;
  [key: string]: unknown;
}

export async function dispatchZaloAlert(
  env: Env,
  payload: IngestPayload,
): Promise<{ sent: boolean; mode: "zbs" | "mock" }> {
  const token = env.ZALO_OA_ACCESS_TOKEN;
  const templateId = env.ZALO_ZBS_TEMPLATE_ID;
  const recipients = (env.ZALO_RECIPIENT_IDS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  if (!token || !templateId || recipients.length === 0) {
    console.log("[ZBS MOCK]", JSON.stringify(payload));
    return { sent: true, mode: "mock" };
  }

  for (const userId of recipients) {
    await fetch("https://openapi.zalo.me/v3.0/oa/message/transaction", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        access_token: token,
      },
      body: JSON.stringify({
        recipient: { user_id: userId },
        message: {
          attachment: {
            type: "template",
            payload: {
              template_type: "transaction_event",
              language: "VI",
              elements: [
                {
                  type: "header",
                  content: `Fire Overlay: ${String(payload.type)}`,
                },
                {
                  type: "text",
                  content: String(
                    payload.custom_name ?? payload.summary_text ?? "Status update",
                  ),
                },
              ],
              buttons: [
                {
                  title: "Open Live Map",
                  type: "oa.open.url",
                  payload: { url: env.ZALO_MINI_APP_URL ?? "https://zalo.me" },
                },
              ],
            },
          },
        },
      }),
    });
  }
  return { sent: true, mode: "zbs" };
}
