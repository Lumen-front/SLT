PRAGMA journal_mode=WAL;
PRAGMA synchronous=NORMAL;
PRAGMA foreign_keys=ON;

-- Buildings (dynamically renameable)
CREATE TABLE IF NOT EXISTS buildings (
    id INTEGER PRIMARY KEY,             -- 1..5
    display_name TEXT NOT NULL,         -- e.g., "Building A - North"
    tcp_host TEXT NOT NULL,             -- e.g., "10.50.0.11"
    tcp_port INTEGER NOT NULL DEFAULT 4001,
    updated_at INTEGER NOT NULL
);

-- Floors & 2D SVG storage
CREATE TABLE IF NOT EXISTS floors (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    building_id INTEGER NOT NULL REFERENCES buildings(id) ON DELETE CASCADE,
    floor_code TEXT NOT NULL,           -- e.g., "B1", "L01", "L05"
    display_name TEXT NOT NULL,
    svg_content TEXT,                   -- Raw SVG markup; zone elements use id="zone_<key>"
    UNIQUE(building_id, floor_code)
);

-- 8-Loop Device / Node Mapping (dynamically renameable)
CREATE TABLE IF NOT EXISTS devices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    building_id INTEGER NOT NULL REFERENCES buildings(id) ON DELETE CASCADE,
    panel_address TEXT NOT NULL,        -- e.g., "L04D018", "L07M005"
    custom_name TEXT NOT NULL,          -- Renameable label shown in UI/alerts
    floor_code TEXT NOT NULL,
    svg_zone_id TEXT,                   -- Matches SVG element id for highlighting
    category TEXT NOT NULL CHECK(category IN ('FIRE', 'SUPPRESSION', 'SYSTEM')),
    UNIQUE(building_id, panel_address)
);

-- Latched active alarms (survives PC reboot)
CREATE TABLE IF NOT EXISTS active_alerts (
    building_id INTEGER NOT NULL,
    panel_address TEXT NOT NULL,
    state TEXT NOT NULL,                -- ALARM | SUPERVISORY | TROUBL
    category TEXT NOT NULL,             -- FIRE | SUPPRESSION | SYSTEM
    floor_code TEXT NOT NULL,
    custom_name TEXT NOT NULL,
    raw_line TEXT NOT NULL,
    triggered_at INTEGER NOT NULL,
    PRIMARY KEY (building_id, panel_address)
);

-- Permanent audit log
CREATE TABLE IF NOT EXISTS event_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    building_id INTEGER NOT NULL,
    panel_address TEXT,
    state TEXT NOT NULL,
    category TEXT NOT NULL,
    floor_code TEXT,
    message TEXT NOT NULL,
    raw_line TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

-- Fire Team Hotlines & Viettel LTE Alert Recipients
CREATE TABLE IF NOT EXISTS hotlines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    label TEXT NOT NULL,                -- e.g., "On-Site Fire Team", "PCCC 114", "Utilities Manager"
    phone_number TEXT NOT NULL,
    is_primary INTEGER NOT NULL DEFAULT 0,
    receive_lte_sms INTEGER NOT NULL DEFAULT 0,
    receive_lte_call INTEGER NOT NULL DEFAULT 0
);

-- Outbound Store-and-Forward Queue (for Cloudflare Worker outages)
CREATE TABLE IF NOT EXISTS outbound_queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    payload_json TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);
