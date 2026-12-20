use std::collections::HashMap;
use std::sync::Arc;

use anyhow::Result;
use chrono::Utc;
use serde::Serialize;
use sqlx::SqlitePool;
use tokio::sync::{RwLock, broadcast};
use tracing::{info, warn};

use crate::db::{self, ActiveAlertView};
use crate::parser::{LineParser, ParsedLine, infer_category};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum CommStatus {
    Online,
    CommLoss,
}

#[derive(Debug, Clone, Serialize)]
pub struct SnapshotBuilding {
    pub id: i64,
    pub display_name: String,
    pub comm_status: CommStatus,
    pub overall_status: String,
    pub active_alerts: Vec<ActiveAlertView>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SnapshotMachine {
    pub machine_id: String,
    pub display_name: String,
    pub status: String,
    pub cpu_pct: Option<f64>,
    pub ram_pct: Option<f64>,
    pub disk_free_gb: Option<f64>,
    pub uptime_secs: Option<i64>,
    pub assigned_weekday: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct SnapshotLte {
    pub registered: bool,
    pub csq: Option<i32>,
    pub last_checked_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SnapshotHotline {
    pub id: i64,
    pub label: String,
    pub phone_number: String,
    pub is_primary: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "SCREAMING_SNAKE_CASE")]
pub enum WsMessage {
    Snapshot {
        buildings: Vec<SnapshotBuilding>,
        machines: Vec<SnapshotMachine>,
        lte: SnapshotLte,
        hotlines: Vec<SnapshotHotline>,
    },
    PanelEvent {
        building_id: i64,
        state: String,
        category: String,
        floor_code: String,
        svg_zone_id: Option<String>,
        panel_address: Option<String>,
        custom_name: String,
        raw_line: String,
        timestamp: i64,
    },
    RebootCommand {
        target_machine_id: String,
        countdown_secs: u64,
        dry_run: bool,
    },
}

#[derive(Debug)]
struct Inner {
    pool: SqlitePool,
    parser: LineParser,
    comm_status: RwLock<HashMap<i64, CommStatus>>,
    tx: broadcast::Sender<WsMessage>,
}

#[derive(Debug, Clone)]
pub struct AppState {
    inner: Arc<Inner>,
}

impl AppState {
    pub fn new(pool: SqlitePool, parser: LineParser, building_ids: &[i64]) -> Self {
        let mut initial = HashMap::new();
        for &id in building_ids {
            initial.insert(id, CommStatus::CommLoss);
        }
        let (tx, _) = broadcast::channel(512);
        Self {
            inner: Arc::new(Inner {
                pool,
                parser,
                comm_status: RwLock::new(initial),
                tx,
            }),
        }
    }

    pub fn pool(&self) -> &SqlitePool {
        &self.inner.pool
    }

    pub fn subscribe(&self) -> broadcast::Receiver<WsMessage> {
        self.inner.tx.subscribe()
    }

    pub fn broadcast(&self, msg: WsMessage) {
        let _ = self.inner.tx.send(msg);
    }

    pub async fn set_comm_status(
        &self,
        building_id: i64,
        new_status: CommStatus,
        emit_event: bool,
    ) -> Result<()> {
        let changed = {
            let mut map = self.inner.comm_status.write().await;
            let prev = map.insert(building_id, new_status);
            prev != Some(new_status)
        };

        if changed && emit_event {
            let now = Utc::now().timestamp();
            let (state, custom_name, raw_line) = match new_status {
                CommStatus::CommLoss => (
                    "COMM_LOSS",
                    "Panel TCP Communication Lost",
                    format!("COMM_LOSS BLDG {building_id}"),
                ),
                CommStatus::Online => (
                    "COMM_RESTORED",
                    "Panel TCP Communication Restored",
                    format!("COMM_RESTORED BLDG {building_id}"),
                ),
            };
            db::append_event_log(
                &self.inner.pool,
                building_id,
                None,
                state,
                "SYSTEM",
                None,
                custom_name,
                &raw_line,
                now,
            )
            .await?;
            info!(building_id, state, "panel communication status changed");
            self.broadcast(WsMessage::PanelEvent {
                building_id,
                state: state.to_string(),
                category: "SYSTEM".to_string(),
                floor_code: "PANEL".to_string(),
                svg_zone_id: None,
                panel_address: None,
                custom_name: custom_name.to_string(),
                raw_line,
                timestamp: now,
            });
        }
        Ok(())
    }

    pub async fn handle_panel_line(&self, building_id: i64, raw_line: &str) -> Result<()> {
        let now = Utc::now().timestamp();
        match self.inner.parser.parse(raw_line) {
            ParsedLine::Empty => Ok(()),
            ParsedLine::Reset { raw } => {
                let cleared = db::clear_building_alerts(&self.inner.pool, building_id).await?;
                db::append_event_log(
                    &self.inner.pool,
                    building_id,
                    None,
                    "SYSTEM_RESET",
                    "SYSTEM",
                    None,
                    &format!("System reset cleared {cleared} active alert(s)"),
                    &raw,
                    now,
                )
                .await?;
                info!(building_id, cleared, "system reset received");
                self.broadcast(WsMessage::PanelEvent {
                    building_id,
                    state: "SYSTEM_RESET".to_string(),
                    category: "SYSTEM".to_string(),
                    floor_code: "ALL".to_string(),
                    svg_zone_id: None,
                    panel_address: None,
                    custom_name: format!("System Reset ({cleared} cleared)"),
                    raw_line: raw,
                    timestamp: now,
                });
                Ok(())
            }
            ParsedLine::Event {
                state,
                description,
                panel_address,
                raw,
            } => {
                let device = db::find_device(&self.inner.pool, building_id, &panel_address).await?;
                let (category, floor_code, custom_name, svg_zone_id) = match device {
                    Some(d) => (d.category, d.floor_code, d.custom_name, d.svg_zone_id),
                    None => (
                        infer_category(&description).to_string(),
                        "UNKNOWN".to_string(),
                        description,
                        None,
                    ),
                };

                if state == "CLEAR" {
                    db::clear_active_alert(&self.inner.pool, building_id, &panel_address).await?;
                } else {
                    db::upsert_active_alert(
                        &self.inner.pool,
                        building_id,
                        &panel_address,
                        &state,
                        &category,
                        &floor_code,
                        &custom_name,
                        &raw,
                        now,
                    )
                    .await?;
                }

                db::append_event_log(
                    &self.inner.pool,
                    building_id,
                    Some(&panel_address),
                    &state,
                    &category,
                    Some(&floor_code),
                    &custom_name,
                    &raw,
                    now,
                )
                .await?;

                info!(
                    building_id,
                    state, panel_address, category, "processed panel event"
                );
                self.broadcast(WsMessage::PanelEvent {
                    building_id,
                    state,
                    category,
                    floor_code,
                    svg_zone_id,
                    panel_address: Some(panel_address),
                    custom_name,
                    raw_line: raw,
                    timestamp: now,
                });
                Ok(())
            }
            ParsedLine::Unparsed { raw } => {
                warn!(building_id, raw, "unparsed panel line logged");
                db::append_event_log(
                    &self.inner.pool,
                    building_id,
                    None,
                    "INFO",
                    "UNPARSED",
                    None,
                    &raw,
                    &raw,
                    now,
                )
                .await?;
                Ok(())
            }
        }
    }

    pub async fn build_snapshot(&self) -> Result<WsMessage> {
        let buildings_db = db::list_buildings(&self.inner.pool).await?;
        let alerts_db = db::list_active_alerts(&self.inner.pool).await?;
        let machines_db = db::list_machines(&self.inner.pool).await?;
        let hotlines_db = db::list_hotlines(&self.inner.pool).await?;
        let comm_map = self.inner.comm_status.read().await;

        let buildings = buildings_db
            .into_iter()
            .map(|b| {
                let b_alerts: Vec<ActiveAlertView> = alerts_db
                    .iter()
                    .filter(|a| a.building_id == b.id)
                    .cloned()
                    .collect();
                let comm = comm_map.get(&b.id).copied().unwrap_or(CommStatus::CommLoss);
                let overall_status = compute_overall_status(comm, &b_alerts);
                SnapshotBuilding {
                    id: b.id,
                    display_name: b.display_name,
                    comm_status: comm,
                    overall_status,
                    active_alerts: b_alerts,
                }
            })
            .collect();

        let machines = machines_db
            .into_iter()
            .map(|m| SnapshotMachine {
                machine_id: m.machine_id,
                display_name: m.display_name,
                status: m.status,
                cpu_pct: m.cpu_pct,
                ram_pct: m.ram_pct,
                disk_free_gb: m.disk_free_gb,
                uptime_secs: m.uptime_secs,
                assigned_weekday: m.assigned_weekday,
            })
            .collect();

        let hotlines = hotlines_db
            .into_iter()
            .map(|h| SnapshotHotline {
                id: h.id,
                label: h.label,
                phone_number: h.phone_number,
                is_primary: h.is_primary != 0,
            })
            .collect();

        Ok(WsMessage::Snapshot {
            buildings,
            machines,
            lte: SnapshotLte {
                registered: false,
                csq: None,
                last_checked_at: None,
            },
            hotlines,
        })
    }

    pub async fn broadcast_snapshot(&self) -> Result<()> {
        let snap = self.build_snapshot().await?;
        self.broadcast(snap);
        Ok(())
    }
}

fn compute_overall_status(comm: CommStatus, alerts: &[ActiveAlertView]) -> String {
    if alerts
        .iter()
        .any(|a| a.state == "ALARM" && a.category == "FIRE")
    {
        return "ALARM".to_string();
    }
    if alerts
        .iter()
        .any(|a| a.state == "ALARM" && a.category == "SUPPRESSION")
    {
        return "SUPPRESSION".to_string();
    }
    if alerts.iter().any(|a| a.state == "SUPERVISORY") {
        return "SUPERVISORY".to_string();
    }
    if alerts.iter().any(|a| a.state == "TROUBL") {
        return "TROUBL".to_string();
    }
    if comm == CommStatus::CommLoss {
        return "COMM_LOSS".to_string();
    }
    "NORMAL".to_string()
}
