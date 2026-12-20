use std::str::FromStr;

use anyhow::{Context, Result};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use sqlx::{FromRow, SqlitePool};

use crate::config::BuildingConfig;

const MIGRATION_001: &str = include_str!("../migrations/001_init.sql");
const MIGRATION_002: &str = include_str!("../migrations/002_machines.sql");

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct BuildingRow {
    pub id: i64,
    pub display_name: String,
    pub tcp_host: String,
    pub tcp_port: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct FloorRow {
    pub id: i64,
    pub building_id: i64,
    pub floor_code: String,
    pub display_name: String,
    pub svg_content: Option<String>,
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct DeviceRow {
    pub id: i64,
    pub building_id: i64,
    pub panel_address: String,
    pub custom_name: String,
    pub floor_code: String,
    pub svg_zone_id: Option<String>,
    pub category: String,
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct ActiveAlertView {
    pub building_id: i64,
    pub panel_address: String,
    pub state: String,
    pub category: String,
    pub floor_code: String,
    pub custom_name: String,
    pub svg_zone_id: Option<String>,
    pub raw_line: String,
    pub triggered_at: i64,
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct EventLogRow {
    pub id: i64,
    pub building_id: i64,
    pub panel_address: Option<String>,
    pub state: String,
    pub category: String,
    pub floor_code: Option<String>,
    pub message: String,
    pub raw_line: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct HotlineRow {
    pub id: i64,
    pub label: String,
    pub phone_number: String,
    pub is_primary: i64,
    pub receive_lte_sms: i64,
    pub receive_lte_call: i64,
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct MachineRow {
    pub machine_id: String,
    pub building_id: Option<i64>,
    pub display_name: String,
    pub os_type: Option<String>,
    pub ip_address: Option<String>,
    pub app_version: Option<String>,
    pub status: String,
    pub cpu_pct: Option<f64>,
    pub ram_pct: Option<f64>,
    pub disk_free_gb: Option<f64>,
    pub uptime_secs: Option<i64>,
    pub last_seen_at: Option<i64>,
    pub auto_reboot_enabled: i64,
    pub reboot_interval_days: i64,
    pub assigned_weekday: i64,
    pub window_start_hhmm: String,
    pub last_reboot_at: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CsvDeviceRecord {
    pub panel_address: String,
    pub custom_name: String,
    pub floor_code: String,
    pub svg_zone_id: Option<String>,
    pub category: String,
}

pub async fn connect_and_migrate(database_url: &str) -> Result<SqlitePool> {
    let options = SqliteConnectOptions::from_str(database_url)
        .with_context(|| format!("invalid database_url: {database_url}"))?
        .create_if_missing(true);

    let pool = SqlitePoolOptions::new()
        .max_connections(8)
        .connect_with(options)
        .await
        .with_context(|| format!("failed to connect SQLite database: {database_url}"))?;

    sqlx::raw_sql("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON;")
        .execute(&pool)
        .await
        .context("failed to apply SQLite WAL pragmas")?;

    sqlx::raw_sql(MIGRATION_001)
        .execute(&pool)
        .await
        .context("failed to run migration 001_init.sql")?;

    sqlx::raw_sql(MIGRATION_002)
        .execute(&pool)
        .await
        .context("failed to run migration 002_machines.sql")?;

    Ok(pool)
}

/// Seeds buildings via INSERT OR IGNORE (preserving runtime renames) and syncs TCP endpoints.
pub async fn seed_buildings(pool: &SqlitePool, buildings: &[BuildingConfig]) -> Result<()> {
    let now = Utc::now().timestamp();
    for b in buildings {
        sqlx::query(
            "INSERT OR IGNORE INTO buildings (id, display_name, tcp_host, tcp_port, updated_at)
             VALUES (?, ?, ?, ?, ?)",
        )
        .bind(b.id)
        .bind(&b.display_name)
        .bind(&b.tcp_host)
        .bind(i64::from(b.tcp_port))
        .bind(now)
        .execute(pool)
        .await?;

        sqlx::query("UPDATE buildings SET tcp_host = ?, tcp_port = ? WHERE id = ?")
            .bind(&b.tcp_host)
            .bind(i64::from(b.tcp_port))
            .bind(b.id)
            .execute(pool)
            .await?;
    }
    Ok(())
}

pub async fn list_buildings(pool: &SqlitePool) -> Result<Vec<BuildingRow>> {
    let rows = sqlx::query_as::<_, BuildingRow>(
        "SELECT id, display_name, tcp_host, tcp_port, updated_at
         FROM buildings ORDER BY id ASC",
    )
    .fetch_all(pool)
    .await?;
    Ok(rows)
}

pub async fn rename_building(pool: &SqlitePool, id: i64, display_name: &str) -> Result<u64> {
    let now = Utc::now().timestamp();
    let res = sqlx::query("UPDATE buildings SET display_name = ?, updated_at = ? WHERE id = ?")
        .bind(display_name)
        .bind(now)
        .bind(id)
        .execute(pool)
        .await?;
    Ok(res.rows_affected())
}

pub async fn find_device(
    pool: &SqlitePool,
    building_id: i64,
    panel_address: &str,
) -> Result<Option<DeviceRow>> {
    let row = sqlx::query_as::<_, DeviceRow>(
        "SELECT id, building_id, panel_address, custom_name, floor_code, svg_zone_id, category
         FROM devices WHERE building_id = ? AND panel_address = ?",
    )
    .bind(building_id)
    .bind(panel_address)
    .fetch_optional(pool)
    .await?;
    Ok(row)
}

pub async fn list_devices(pool: &SqlitePool, building_id: Option<i64>) -> Result<Vec<DeviceRow>> {
    let rows = match building_id {
        Some(bid) => sqlx::query_as::<_, DeviceRow>(
            "SELECT id, building_id, panel_address, custom_name, floor_code, svg_zone_id, category
                 FROM devices WHERE building_id = ? ORDER BY panel_address ASC",
        )
        .bind(bid)
        .fetch_all(pool)
        .await?,
        None => sqlx::query_as::<_, DeviceRow>(
            "SELECT id, building_id, panel_address, custom_name, floor_code, svg_zone_id, category
                 FROM devices ORDER BY building_id ASC, panel_address ASC",
        )
        .fetch_all(pool)
        .await?,
    };
    Ok(rows)
}

pub async fn update_device(
    pool: &SqlitePool,
    id: i64,
    custom_name: Option<&str>,
    floor_code: Option<&str>,
    svg_zone_id: Option<&str>,
    category: Option<&str>,
) -> Result<u64> {
    let res = sqlx::query(
        "UPDATE devices
         SET custom_name = COALESCE(?, custom_name),
             floor_code = COALESCE(?, floor_code),
             svg_zone_id = COALESCE(?, svg_zone_id),
             category = COALESCE(?, category)
         WHERE id = ?",
    )
    .bind(custom_name)
    .bind(floor_code)
    .bind(svg_zone_id)
    .bind(category)
    .bind(id)
    .execute(pool)
    .await?;
    Ok(res.rows_affected())
}

pub async fn upsert_devices_csv(
    pool: &SqlitePool,
    building_id: i64,
    csv_text: &str,
) -> Result<usize> {
    let mut rdr = csv::ReaderBuilder::new()
        .trim(csv::Trim::All)
        .from_reader(csv_text.as_bytes());
    let mut count = 0usize;
    let mut tx = pool.begin().await?;
    for record in rdr.deserialize::<CsvDeviceRecord>() {
        let rec = record.context("invalid CSV row in device import")?;
        let category = rec.category.to_ascii_uppercase();
        anyhow::ensure!(
            matches!(category.as_str(), "FIRE" | "SUPPRESSION" | "SYSTEM"),
            "invalid category '{category}' for {}",
            rec.panel_address
        );
        sqlx::query(
            "INSERT INTO devices (building_id, panel_address, custom_name, floor_code, svg_zone_id, category)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(building_id, panel_address) DO UPDATE SET
                 custom_name = excluded.custom_name,
                 floor_code = excluded.floor_code,
                 svg_zone_id = excluded.svg_zone_id,
                 category = excluded.category",
        )
        .bind(building_id)
        .bind(rec.panel_address.to_ascii_uppercase())
        .bind(rec.custom_name)
        .bind(rec.floor_code)
        .bind(rec.svg_zone_id.filter(|s| !s.is_empty()))
        .bind(category)
        .execute(&mut *tx)
        .await?;
        count += 1;
    }
    tx.commit().await?;
    Ok(count)
}

#[allow(clippy::too_many_arguments)]
pub async fn upsert_active_alert(
    pool: &SqlitePool,
    building_id: i64,
    panel_address: &str,
    state: &str,
    category: &str,
    floor_code: &str,
    custom_name: &str,
    raw_line: &str,
    triggered_at: i64,
) -> Result<()> {
    sqlx::query(
        "INSERT INTO active_alerts (building_id, panel_address, state, category, floor_code, custom_name, raw_line, triggered_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(building_id, panel_address) DO UPDATE SET
             state = excluded.state,
             category = excluded.category,
             floor_code = excluded.floor_code,
             custom_name = excluded.custom_name,
             raw_line = excluded.raw_line,
             triggered_at = excluded.triggered_at",
    )
    .bind(building_id)
    .bind(panel_address)
    .bind(state)
    .bind(category)
    .bind(floor_code)
    .bind(custom_name)
    .bind(raw_line)
    .bind(triggered_at)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn clear_active_alert(
    pool: &SqlitePool,
    building_id: i64,
    panel_address: &str,
) -> Result<()> {
    sqlx::query("DELETE FROM active_alerts WHERE building_id = ? AND panel_address = ?")
        .bind(building_id)
        .bind(panel_address)
        .execute(pool)
        .await?;
    Ok(())
}

pub async fn clear_building_alerts(pool: &SqlitePool, building_id: i64) -> Result<u64> {
    let res = sqlx::query("DELETE FROM active_alerts WHERE building_id = ?")
        .bind(building_id)
        .execute(pool)
        .await?;
    Ok(res.rows_affected())
}

pub async fn list_active_alerts(pool: &SqlitePool) -> Result<Vec<ActiveAlertView>> {
    let rows = sqlx::query_as::<_, ActiveAlertView>(
        "SELECT a.building_id, a.panel_address, a.state, a.category, a.floor_code,
                a.custom_name, d.svg_zone_id, a.raw_line, a.triggered_at
         FROM active_alerts a
         LEFT JOIN devices d
           ON d.building_id = a.building_id AND d.panel_address = a.panel_address
         ORDER BY a.triggered_at DESC",
    )
    .fetch_all(pool)
    .await?;
    Ok(rows)
}

#[allow(clippy::too_many_arguments)]
pub async fn append_event_log(
    pool: &SqlitePool,
    building_id: i64,
    panel_address: Option<&str>,
    state: &str,
    category: &str,
    floor_code: Option<&str>,
    message: &str,
    raw_line: &str,
    created_at: i64,
) -> Result<()> {
    sqlx::query(
        "INSERT INTO event_log (building_id, panel_address, state, category, floor_code, message, raw_line, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(building_id)
    .bind(panel_address)
    .bind(state)
    .bind(category)
    .bind(floor_code)
    .bind(message)
    .bind(raw_line)
    .bind(created_at)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn list_events(
    pool: &SqlitePool,
    limit: i64,
    building_id: Option<i64>,
) -> Result<Vec<EventLogRow>> {
    let capped = limit.clamp(1, 500);
    let rows = match building_id {
        Some(bid) => {
            sqlx::query_as::<_, EventLogRow>(
                "SELECT id, building_id, panel_address, state, category, floor_code, message, raw_line, created_at
                 FROM event_log WHERE building_id = ? ORDER BY id DESC LIMIT ?",
            )
            .bind(bid)
            .bind(capped)
            .fetch_all(pool)
            .await?
        }
        None => {
            sqlx::query_as::<_, EventLogRow>(
                "SELECT id, building_id, panel_address, state, category, floor_code, message, raw_line, created_at
                 FROM event_log ORDER BY id DESC LIMIT ?",
            )
            .bind(capped)
            .fetch_all(pool)
            .await?
        }
    };
    Ok(rows)
}

pub async fn list_floors(pool: &SqlitePool, building_id: i64) -> Result<Vec<FloorRow>> {
    let rows = sqlx::query_as::<_, FloorRow>(
        "SELECT id, building_id, floor_code, display_name, svg_content
         FROM floors WHERE building_id = ? ORDER BY floor_code ASC",
    )
    .bind(building_id)
    .fetch_all(pool)
    .await?;
    Ok(rows)
}

pub async fn upsert_floor_svg(
    pool: &SqlitePool,
    building_id: i64,
    floor_code: &str,
    display_name: &str,
    svg_content: &str,
) -> Result<()> {
    sqlx::query(
        "INSERT INTO floors (building_id, floor_code, display_name, svg_content)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(building_id, floor_code) DO UPDATE SET
             display_name = excluded.display_name,
             svg_content = excluded.svg_content",
    )
    .bind(building_id)
    .bind(floor_code)
    .bind(display_name)
    .bind(svg_content)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn list_hotlines(pool: &SqlitePool) -> Result<Vec<HotlineRow>> {
    let rows = sqlx::query_as::<_, HotlineRow>(
        "SELECT id, label, phone_number, is_primary, receive_lte_sms, receive_lte_call
         FROM hotlines ORDER BY is_primary DESC, id ASC",
    )
    .fetch_all(pool)
    .await?;
    Ok(rows)
}

pub async fn insert_hotline(
    pool: &SqlitePool,
    label: &str,
    phone_number: &str,
    is_primary: bool,
    receive_lte_sms: bool,
    receive_lte_call: bool,
) -> Result<i64> {
    let res = sqlx::query(
        "INSERT INTO hotlines (label, phone_number, is_primary, receive_lte_sms, receive_lte_call)
         VALUES (?, ?, ?, ?, ?)",
    )
    .bind(label)
    .bind(phone_number)
    .bind(i64::from(is_primary))
    .bind(i64::from(receive_lte_sms))
    .bind(i64::from(receive_lte_call))
    .execute(pool)
    .await?;
    Ok(res.last_insert_rowid())
}

pub async fn delete_hotline(pool: &SqlitePool, id: i64) -> Result<u64> {
    let res = sqlx::query("DELETE FROM hotlines WHERE id = ?")
        .bind(id)
        .execute(pool)
        .await?;
    Ok(res.rows_affected())
}

pub async fn list_machines(pool: &SqlitePool) -> Result<Vec<MachineRow>> {
    let rows = sqlx::query_as::<_, MachineRow>(
        "SELECT machine_id, building_id, display_name, os_type, ip_address, app_version,
                status, cpu_pct, ram_pct, disk_free_gb, uptime_secs, last_seen_at,
                auto_reboot_enabled, reboot_interval_days, assigned_weekday,
                window_start_hhmm, last_reboot_at
         FROM utility_machines ORDER BY assigned_weekday ASC, machine_id ASC",
    )
    .fetch_all(pool)
    .await?;
    Ok(rows)
}

#[allow(clippy::too_many_arguments)]
pub async fn upsert_machine_heartbeat(
    pool: &SqlitePool,
    machine_id: &str,
    display_name: Option<&str>,
    os_type: Option<&str>,
    ip_address: Option<&str>,
    app_version: Option<&str>,
    cpu_pct: f64,
    ram_pct: f64,
    disk_free_gb: f64,
    uptime_secs: i64,
    now: i64,
) -> Result<()> {
    let default_name = display_name.unwrap_or(machine_id);
    let next_day: i64 = sqlx::query_scalar(
        "SELECT COALESCE((SELECT (MAX(assigned_weekday) + 1) % 7 FROM utility_machines), 0)",
    )
    .fetch_one(pool)
    .await?;
    sqlx::query(
        "INSERT INTO utility_machines
            (machine_id, display_name, os_type, ip_address, app_version, status,
             cpu_pct, ram_pct, disk_free_gb, uptime_secs, last_seen_at, assigned_weekday)
         VALUES (?, ?, ?, ?, ?, 'ONLINE', ?, ?, ?, ?, ?, ?)
         ON CONFLICT(machine_id) DO UPDATE SET
             os_type = COALESCE(excluded.os_type, utility_machines.os_type),
             ip_address = COALESCE(excluded.ip_address, utility_machines.ip_address),
             app_version = COALESCE(excluded.app_version, utility_machines.app_version),
             status = 'ONLINE',
             cpu_pct = excluded.cpu_pct,
             ram_pct = excluded.ram_pct,
             disk_free_gb = excluded.disk_free_gb,
             uptime_secs = excluded.uptime_secs,
             last_seen_at = excluded.last_seen_at",
    )
    .bind(machine_id)
    .bind(default_name)
    .bind(os_type)
    .bind(ip_address)
    .bind(app_version)
    .bind(cpu_pct)
    .bind(ram_pct)
    .bind(disk_free_gb)
    .bind(uptime_secs)
    .bind(now)
    .bind(next_day)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn shuffle_machine_weekdays(pool: &SqlitePool) -> Result<Vec<(String, i64)>> {
    let machines = list_machines(pool).await?;
    let mut days: Vec<i64> = (0..7).collect();
    // Deterministic-free simple rotation shifted by current unix nanos
    let shift = (Utc::now().timestamp_subsec_nanos() as usize) % days.len();
    days.rotate_left(shift);
    let mut out = Vec::with_capacity(machines.len());
    let mut tx = pool.begin().await?;
    for (idx, m) in machines.iter().enumerate() {
        let day = days[idx % days.len()];
        sqlx::query("UPDATE utility_machines SET assigned_weekday = ? WHERE machine_id = ?")
            .bind(day)
            .bind(&m.machine_id)
            .execute(&mut *tx)
            .await?;
        out.push((m.machine_id.clone(), day));
    }
    tx.commit().await?;
    Ok(out)
}
