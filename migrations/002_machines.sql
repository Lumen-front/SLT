-- Utility PC Health Telemetry & Staggered Auto-Reboot Schedule
CREATE TABLE IF NOT EXISTS utility_machines (
    machine_id TEXT PRIMARY KEY,            -- e.g., "pc_bldg_1" .. "pc_bldg_5", "pc_manager"
    building_id INTEGER REFERENCES buildings(id) ON DELETE SET NULL,
    display_name TEXT NOT NULL,             -- Renameable in Admin UI
    os_type TEXT,                           -- "windows" | "linux"
    ip_address TEXT,
    app_version TEXT,
    -- Live Health Telemetry
    status TEXT NOT NULL DEFAULT 'OFFLINE', -- ONLINE | OFFLINE | REBOOTING
    cpu_pct REAL,
    ram_pct REAL,
    disk_free_gb REAL,
    uptime_secs INTEGER,
    last_seen_at INTEGER,
    -- Staggered Reboot Policy (Editable in Admin UI)
    auto_reboot_enabled INTEGER NOT NULL DEFAULT 1,
    reboot_interval_days INTEGER NOT NULL DEFAULT 7,
    assigned_weekday INTEGER NOT NULL,      -- 0=Sun .. 6=Sat (unique per machine)
    window_start_hhmm TEXT NOT NULL DEFAULT '03:00',
    last_reboot_at INTEGER
);
