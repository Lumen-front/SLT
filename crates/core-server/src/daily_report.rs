use anyhow::Result;
use chrono::{DateTime, Utc};
use chrono_tz::Tz;
use serde::Serialize;

use crate::db;
use crate::state::{AppState, CommStatus, WsMessage};

#[derive(Debug, Clone, Serialize)]
pub struct DailyHealthReport {
    pub r#type: &'static str,
    pub generated_at: i64,
    pub local_time: String,
    pub buildings_total: usize,
    pub panels_online: usize,
    pub active_alerts_total: usize,
    pub machines_total: usize,
    pub machines_online: usize,
    pub low_disk_warnings: Vec<String>,
    pub next_scheduled_reboot: Option<String>,
    pub lte_registered: bool,
    pub lte_csq: Option<i32>,
    pub summary_text: String,
}

const WEEKDAYS: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/// Compiles the start-of-day health report from SQLite + in-memory state.
/// Never queries the N-6000 panels over RS-232.
pub async fn compile_daily_report(
    state: &AppState,
    tz: Tz,
    now_utc: DateTime<Utc>,
) -> Result<DailyHealthReport> {
    let snap = state.build_snapshot().await?;
    let (buildings, lte) = match snap {
        WsMessage::Snapshot { buildings, lte, .. } => (buildings, lte),
        _ => (
            Vec::new(),
            crate::state::SnapshotLte {
                registered: false,
                csq: None,
                last_checked_at: None,
            },
        ),
    };

    let machines = db::list_machines(state.pool()).await?;
    let panels_online = buildings
        .iter()
        .filter(|b| b.comm_status == CommStatus::Online)
        .count();
    let active_alerts_total: usize = buildings.iter().map(|b| b.active_alerts.len()).sum();
    let machines_online = machines.iter().filter(|m| m.status == "ONLINE").count();

    let low_disk_warnings: Vec<String> = machines
        .iter()
        .filter_map(|m| match m.disk_free_gb {
            Some(gb) if gb < 10.0 => Some(format!("{} ({:.1} GB free)", m.display_name, gb)),
            _ => None,
        })
        .collect();

    let next_scheduled_reboot = machines
        .iter()
        .find(|m| m.auto_reboot_enabled != 0)
        .map(|m| {
            let day = WEEKDAYS
                .get(m.assigned_weekday as usize)
                .copied()
                .unwrap_or("?");
            format!("{} ({} {})", m.display_name, day, m.window_start_hhmm)
        });

    let local_time = now_utc
        .with_timezone(&tz)
        .format("%Y-%m-%d %H:%M %Z")
        .to_string();

    let lte_str = if lte.registered {
        format!("OK (CSQ {}/31)", lte.csq.unwrap_or(0))
    } else {
        "Offline".to_string()
    };

    let summary_text = format!(
        "Daily Fire Overlay Report ({local_time})\nPanels: {panels_online}/{} online | Active Alerts: {active_alerts_total}\nUtility PCs: {machines_online}/{} online | Low Disk: {}\nLTE Modem: {lte_str}",
        buildings.len(),
        machines.len(),
        if low_disk_warnings.is_empty() {
            "None".to_string()
        } else {
            low_disk_warnings.join(", ")
        }
    );

    Ok(DailyHealthReport {
        r#type: "DAILY_REPORT",
        generated_at: now_utc.timestamp(),
        local_time,
        buildings_total: buildings.len(),
        panels_online,
        active_alerts_total,
        machines_total: machines.len(),
        machines_online,
        low_disk_warnings,
        next_scheduled_reboot,
        lte_registered: lte.registered,
        lte_csq: lte.csq,
        summary_text,
    })
}
