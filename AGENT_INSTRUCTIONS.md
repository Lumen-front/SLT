# AI Coding Agent Execution Instructions

You are building the **Multi-Building Notifier N-6000 Management Overlay** defined in `PROJECT_PLAN.md`.

## Operating Rules
1. **Work strictly phase-by-phase** (Phase 1 -> Phase 2 -> Phase 2.5 -> Phase 3 -> Phase 4 -> Phase 5). Do not skip ahead until the current phase's Verification Gate passes.
2. **Respect the Read-Only Hardware Boundary:** `tcp_reader.rs` must NEVER write bytes to the N-6000 TCP sockets.
3. **Zero External CDN Assets:** Never use Google Fonts, unpkg, jsDelivr, or external icon URLs in `web-ui`. Bundle everything locally.
4. **Follow `API_CONTRACTS.md`:** Use the exact JSON field names, WebSocket message types, and HMAC header format defined in `API_CONTRACTS.md`.
5. **Cross-Platform Discipline:** Avoid OS-specific shell commands where Rust crates exist (`sysinfo`, `system_shutdown`, `serialport`, `sqlx`). Test compilation for both Linux and Windows targets.

## Starting Prompt for Phase 1
> Initialize the Cargo workspace (`crates/core-server` and `crates/panel-simulator`), apply `migrations/001_init.sql` and `migrations/002_machines.sql` with SQLite WAL mode, implement `config.rs` matching `config.example.toml`, and build `tcp_reader.rs` + `state.rs`. Verify with `panel-simulator` that `ALARM`, `WATERFLOW`, `CLEAR`, `SYSTEM RESET`, and `COMM_LOSS` all work and survive a `core-server` restart.
