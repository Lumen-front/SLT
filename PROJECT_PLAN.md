# Project Blueprint: Multi-Building Notifier N-6000 Management Overlay

## 1. System Constraints & Guardrails (Non-Negotiable)
1. **Strictly Read-Only:** The software must **never** transmit control commands (Acknowledge, Silence, Reset) back to any Honeywell Notifier N-6000 panel. This preserves Vietnam PCCC compliance (TCVN 7568-14:2025) as a strictly supplemental IT/management overlay.
2. **Zero Inbound Internet Access:** The internal fiber network (`10.50.0.0/24`) accepts **zero** inbound connections from the internet. The Utilities Manager PC only initiates **outbound HTTPS `POST`** requests to the Cloudflare Worker through a locked-down firewall.
3. **100% Offline Local UI:** All frontend assets (JS, CSS, fonts, icons, SVGs) must be compiled and embedded directly inside the Rust binary (`rust-embed`) and Tauri app. Zero external CDN requests.
4. **24/7 Cross-Platform Uptime:** Must compile and run natively on both **Linux (`systemd`)** and **Windows (Windows Service)** without memory leaks or manual restarts.

---

## 2. Architecture & Component Map

```text
[5x N-6000 Panels (8 loops each)] --RS-232 (TX/RX/GND)--> [5x Moxa NPort 5110A (TCP:4001)]
                                                                 |
                                                   (Isolated Single-Mode Fiber)
                                                                 |
                                        +------------------------+------------------------+
                                        v                                                 v
                         [5x Building Utility PCs]                         [Utilities Manager PC — Rust Core]
                         (Tauri v2 Desktop App:                            • TCP N-6000 Stream Reader (tokio)
                          2D SVG + Live Feed + Hotline +                   • SQLite (WAL mode: Mapping + Logs)
                          sysinfo Health + Staggered Reboot)               • Embedded Web/WS Server (axum)
                                                                           • Viettel LTE SIM Modem (AT cmds)
                                                                           • Daily Health Report Scheduler
                                                                                          |
                                                                      (Outbound-Only HTTPS POST + HMAC)
                                                                                          v
                                                                          [Cloudflare Worker + Durable Object]
                                                                          • Holds latest state & WS Hibernation
                                                                          • Site-offline Watchdog (DO Alarm)
                                                                                          |
                                                                        +-----------------+-----------------+
                                                                        v                                   v
                                                             [Zalo OA / ZBS API]                    [Zalo Mini App]
                                                          (Instant Alert Messages                 (Live 5-Bldg Status,
                                                           to Full Zalo App)                       SVG/Floor View &
                                                                                                   1-Tap Fire Hotline)
```

---

## 3. Monorepo Structure

```text
fire-overlay/
├── config.example.toml
├── crates/
│   ├── core-server/           # Rust (tokio + axum + sqlx + rust-embed)
│   │   ├── src/
│   │   │   ├── main.rs        # CLI / systemd / Windows Service entrypoint
│   │   │   ├── config.rs      # TOML config loader
│   │   │   ├── tcp_reader.rs  # 5x persistent TCP sockets + reconnect + N-6000 parser
│   │   │   ├── state.rs       # In-memory latched state + SQLite persistence
│   │   │   ├── db.rs          # SQLite migrations, mappings, renames, hotlines
│   │   │   ├── lte_modem.rs   # Viettel LTE SIM serial AT-command SMS/Voice module
│   │   │   ├── relay_push.rs  # Outbound HTTPS + HMAC push & store-and-forward queue
│   │   │   ├── reboot_mgr.rs  # Staggered auto-reboot coordinator (1 PC/day max)
│   │   │   ├── daily_report.rs# Start-of-day health report compiler & dispatcher
│   │   │   └── web_api.rs     # REST CRUD + WebSocket broadcast + embedded UI
│   │   └── migrations/
│   │       ├── 001_init.sql
│   │       └── 002_machines.sql
│   └── panel-simulator/       # Rust CLI tool simulating 5x N-6000 TCP streams
├── web-ui/                    # React + TypeScript + Vite (Local PC Dashboard)
│   └── src/
│       └── components/
│           ├── SvgFloorMap.tsx    # Interactive 2D SVG viewer with zone highlighting
│           ├── LiveAlertFeed.tsx  # Real-time Fire/Suppression/Comm-Loss ticker
│           ├── HotlineBar.tsx     # Always-visible Fire Team emergency contacts
│           ├── MachineHealth.tsx  # Utility PC telemetry & staggered reboot controls
│           └── AdminManager.tsx   # Rename buildings/nodes, upload SVGs, edit SQLite map
├── apps/
│   └── utility-desktop/       # Tauri v2 desktop app (Windows & Linux)
│       └── src-tauri/         # Wraps web-ui + sysinfo telemetry + system_shutdown
├── cloudflare-relay/          # TypeScript Cloudflare Worker + Durable Object
│   └── src/
│       ├── index.ts           # HMAC auth verifier + route dispatcher
│       ├── state_do.ts        # Durable Object (WebSocket Hibernation + Watchdog)
│       └── zalo_zbs.ts        # Zalo OA / ZBS Template Message dispatcher
└── zalo-mini-app/             # Zalo Mini App (ZMP SDK + React/TS)
    └── src/
        ├── pages/index.tsx    # 5-building overview + active floor/suppression badges
        ├── pages/map.tsx      # Mobile-friendly 2D SVG floor view
        └── components/HotlineCall.tsx # One-tap Fire Team call via zmp-sdk
```

---

## 4. Core Component Specifications

### A. Rust Core Backend (`crates/core-server`)
* **Recommended Crates:** `tokio` (full), `axum` (HTTP + WebSockets), `sqlx` (SQLite), `serde` / `serde_json`, `regex`, `reqwest` (rustls-tls), `hmac` + `sha2`, `serialport`, `rust-embed`, `tracing`, `chrono`, `chrono-tz`.
* **SQLite Mode:** Enable `PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;` on startup.
* **TCP Reader & Watchdog (`tcp_reader.rs`):**
  * Spawn 1 independent Tokio task per building (`1..=5`) with exponential backoff reconnect (`1s -> 2s -> 5s` max).
  * Enable TCP keepalive; if the socket drops or fails to connect for >10s, immediately broadcast `COMM_LOSS` for that building.
  * The N-6000 RS-232 printer port is **event-driven** (silent when healthy). Load the ASCII regex from `config.toml` so column spacing can be adjusted after capturing live N-6000 lines.
  * On `CLEAR`, remove `(building_id, panel_address)` from `active_alerts`. On `SYSTEM RESET`, clear all `active_alerts` for that `building_id`.
* **Viettel LTE SIM Module (`lte_modem.rs`):**
  * Connects to a local 4G/LTE USB/serial modem (e.g., Quectel EC25 / SIMCom SIM7600) via `serialport` (`115200 8N1`).
  * Runs `AT+CSQ` and `AT+CREG?` every 5 minutes and exposes signal strength in the UI.
  * On `FIRE` or `SUPPRESSION` alarm, dispatches plain ASCII SMS (`AT+CMGF=1`, `AT+CMGS="<phone>"`) and optionally initiates a voice ring (`ATD<phone>;`) to hotlines flagged with `receive_lte_sms` / `receive_lte_call`. Works with zero internet.
* **Outbound-Only Push (`relay_push.rs`):**
  * Signs every JSON body with `X-Signature: HMAC-SHA256(secret, timestamp + "." + body)` and `X-Timestamp`.
  * Sends an outbound heartbeat to the Cloudflare Worker every **60 seconds**.
  * If the HTTPS push fails, writes the payload to `outbound_queue` in SQLite and retries every 10 seconds until delivered.

### B. Utility PC Desktop App (`apps/utility-desktop` — Tauri v2)
* Packages `web-ui` into a native desktop app for **Windows (`.msi`/`.exe`)** and **Linux (`.deb`/`.AppImage`)**.
* Uses `tauri-plugin-autostart` (auto-launch on OS boot) and `tauri-plugin-single-instance`.
* Runs in fullscreen kiosk mode with an Admin PIN shortcut to exit.
* **Health Telemetry (`sysinfo`):** Every 30 seconds, reports `machine_id`, `os_type`, `cpu_pct`, `ram_pct`, `disk_free_gb`, `uptime_secs`, and `app_version` to `core-server`. Missing 3 heartbeats (90s) flags `PC_OFFLINE`.

### C. Staggered Auto-Restart Coordinator (`reboot_mgr.rs`)
* `core-server` is the single coordinator for all 6 PCs (5 Building PCs + Manager PC).
* **Non-Overlapping Schedule:** Each PC has a unique `assigned_weekday` (0–6) and configurable `reboot_interval_days` (default 7) + quiet window (default `03:00–04:00` `Asia/Ho_Chi_Minh`). Admin UI can edit any machine's day or click **"Shuffle Non-Overlapping Days"**.
* **Mandatory Safety Gates (checked before sending `REBOOT_NOW`):**
  1. **Zero Active Fire/Suppression:** Abort/defer if *any* building has an active `FIRE` or `SUPPRESSION` alert.
  2. **1-at-a-Time Lock:** Only 1 machine may reboot per calendar day, and never while another machine is `OFFLINE` or `REBOOTING`.
  3. **Graceful Execution:** Target Tauri app displays a 30-second countdown banner before calling `system_shutdown::reboot()`.

### D. Start-of-Day Health Report (`daily_report.rs`)
* Runs daily at a configurable time (default `07:30` `Asia/Ho_Chi_Minh`). Does **not** query the N-6000 over RS-232.
* Compiles: (1) 5-building panel status & active counts, (2) 5 utility PCs online count + low-disk warnings (<10 GB) + next scheduled reboot, (3) Viettel LTE modem signal (`AT+CSQ`).
* Pushes outbound to Cloudflare Worker -> Zalo OA / Mini App (and optional Viettel LTE SMS).

### E. Cloudflare Worker Relay (`cloudflare-relay`) & Zalo Mini App (`zalo-mini-app`)
* **Durable Object (`SiteStateDO`):** Uses WebSocket Hibernation (`ctx.acceptWebSocket`), stores latest 5-building state + custom names + hotlines, and runs a 3-minute `SITE_OFFLINE` watchdog via `ctx.storage.setAlarm`.
* **Zalo OA / ZBS (`zalo_zbs.ts`):** Sends instant alerts to the full Zalo App via ZBS Template Message API with a deep-link CTA to the Zalo Mini App (plus a mock/webhook fallback for testing).
* **Zalo Mini App:** Built with `zmp-sdk` + React/TS; whitelisted Zalo User IDs; connects via WSS to the Worker; displays 5-building status, 2D SVG floor view, and 1-tap Fire Team Hotline (`openPhone`).

---

## 5. Phased Execution Plan & Verification Gates

| Phase | Deliverable | Verification Gate |
| :--- | :--- | :--- |
| **Phase 1** | `crates/panel-simulator` + `crates/core-server` (`db.rs`, `tcp_reader.rs`, `state.rs`) | Simulator fires `ALARM`, `WATERFLOW`, `CLEAR`, `SYSTEM RESET` across 5 local TCP ports; Rust backend latches in SQLite, survives kill/restart, and detects `COMM_LOSS` within 10s. |
| **Phase 2** | `web-ui` (2D SVG viewer, Live Feed, Hotline Bar, Admin Rename/CSV Import) embedded in `core-server` | Single Rust binary serves UI offline with zero external network calls; renaming a building/node updates a second browser live; active alerts highlight matching SVG zone IDs. |
| **Phase 2.5** | `apps/utility-desktop` (Tauri v2) + `reboot_mgr.rs` + `daily_report.rs` | `sysinfo` heartbeats update `utility_machines`; dry-run reboot test confirms 1-PC/day limit and immediate abort on simulated `FIRE`; compiles on Windows & Linux. |
| **Phase 3** | `crates/core-server/src/lte_modem.rs` + `systemd`/Windows Service wrappers | Unit-tested against mock serial port (`AT+CSQ`, `AT+CMGS`, `ATD`); cross-platform build verified. |
| **Phase 4** | `cloudflare-relay` (Worker + DO + HMAC + Watchdog + ZBS) + `relay_push.rs` | Manager PC pushes signed events to `wrangler dev`; killing Rust server triggers 3-min `SITE_OFFLINE`; stopping `wrangler` queues alerts in SQLite and flushes on reconnect. |
| **Phase 5** | `zalo-mini-app` (ZMP SDK live viewer + SVG map + 1-tap Hotline) | Runs in Zalo Mini App Studio, connects via WSS, reflects live simulator alarms in <1s, opens Fire Team Hotline dialer. |
