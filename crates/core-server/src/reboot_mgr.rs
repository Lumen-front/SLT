use anyhow::Result;
use chrono::{DateTime, Datelike, NaiveTime, Utc};
use chrono_tz::Tz;
use tracing::{info, warn};

use crate::config::RebootCoordinatorConfig;
use crate::db::{self, MachineRow};
use crate::state::{AppState, WsMessage};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RebootDecision {
    DeferredActiveAlert,
    DeferredMachineUnhealthy(String),
    DeferredDailyLimitReached,
    OutsideWindow,
    NoneDue,
    Trigger {
        machine_id: String,
        countdown_secs: u64,
        dry_run: bool,
    },
}

/// Evaluates the staggered reboot policy against all safety gates:
/// 1. Zero active FIRE or SUPPRESSION alerts across all 5 buildings.
/// 2. At most 1 machine may reboot per calendar day in the configured timezone.
/// 3. Never reboot while another machine is OFFLINE or REBOOTING.
/// 4. Must be inside the configured quiet window (e.g. 03:00..04:00).
pub async fn evaluate_reboot_cycle(
    state: &AppState,
    cfg: &RebootCoordinatorConfig,
    tz: Tz,
    now_utc: DateTime<Utc>,
) -> Result<RebootDecision> {
    if !cfg.enabled {
        return Ok(RebootDecision::NoneDue);
    }

    let local_now = now_utc.with_timezone(&tz);
    let local_time = local_now.time();
    let window_start = NaiveTime::parse_from_str(&cfg.default_window_start, "%H:%M")
        .unwrap_or_else(|_| NaiveTime::from_hms_opt(3, 0, 0).expect("valid time"));
    let window_end = NaiveTime::parse_from_str(&cfg.default_window_end, "%H:%M")
        .unwrap_or_else(|_| NaiveTime::from_hms_opt(4, 0, 0).expect("valid time"));

    if local_time < window_start || local_time >= window_end {
        return Ok(RebootDecision::OutsideWindow);
    }

    // Safety Gate 1: Zero active FIRE or SUPPRESSION alerts
    let alerts = db::list_active_alerts(state.pool()).await?;
    if alerts
        .iter()
        .any(|a| a.state == "ALARM" && matches!(a.category.as_str(), "FIRE" | "SUPPRESSION"))
    {
        warn!("reboot deferred: active FIRE or SUPPRESSION alert detected");
        return Ok(RebootDecision::DeferredActiveAlert);
    }

    let machines = db::list_machines(state.pool()).await?;
    if machines.is_empty() {
        return Ok(RebootDecision::NoneDue);
    }

    // Safety Gate 2: Never reboot while another machine is OFFLINE or REBOOTING
    for m in &machines {
        if m.status == "OFFLINE" || m.status == "REBOOTING" {
            warn!(machine_id = %m.machine_id, status = %m.status, "reboot deferred: machine not online");
            return Ok(RebootDecision::DeferredMachineUnhealthy(
                m.machine_id.clone(),
            ));
        }
    }

    // Safety Gate 3: 1-at-a-time per calendar day lock
    let today = local_now.date_naive();
    let already_rebooted_today = machines.iter().any(|m| {
        m.last_reboot_at.is_some_and(|ts| {
            DateTime::from_timestamp(ts, 0)
                .map(|dt| dt.with_timezone(&tz).date_naive() == today)
                .unwrap_or(false)
        })
    });
    if already_rebooted_today {
        return Ok(RebootDecision::DeferredDailyLimitReached);
    }

    let weekday = i64::from(local_now.weekday().num_days_from_sunday());
    let candidate: Option<&MachineRow> = machines
        .iter()
        .find(|m| m.auto_reboot_enabled != 0 && m.assigned_weekday == weekday);

    let Some(target) = candidate else {
        return Ok(RebootDecision::NoneDue);
    };

    if !cfg.dry_run {
        sqlx::query(
            "UPDATE utility_machines SET last_reboot_at = ?, status = 'REBOOTING' WHERE machine_id = ?",
        )
        .bind(now_utc.timestamp())
        .bind(&target.machine_id)
        .execute(state.pool())
        .await?;
    }

    info!(
        machine_id = %target.machine_id,
        dry_run = cfg.dry_run,
        countdown_secs = cfg.countdown_secs,
        "issuing staggered reboot command"
    );
    state.broadcast(WsMessage::RebootCommand {
        target_machine_id: target.machine_id.clone(),
        countdown_secs: cfg.countdown_secs,
        dry_run: cfg.dry_run,
    });

    Ok(RebootDecision::Trigger {
        machine_id: target.machine_id.clone(),
        countdown_secs: cfg.countdown_secs,
        dry_run: cfg.dry_run,
    })
}

pub fn spawn_reboot_coordinator(
    state: AppState,
    cfg: RebootCoordinatorConfig,
    timezone: String,
) -> tokio::task::JoinHandle<()> {
    let tz: Tz = timezone.parse().unwrap_or(chrono_tz::Asia::Ho_Chi_Minh);
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(60));
        loop {
            interval.tick().await;
            if let Err(err) = evaluate_reboot_cycle(&state, &cfg, tz, Utc::now()).await {
                warn!(%err, "reboot coordinator cycle failed");
            }
        }
    })
}
