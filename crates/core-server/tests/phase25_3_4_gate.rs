use chrono::{TimeZone, Utc};
use core_server::config::{BuildingConfig, RebootCoordinatorConfig};
use core_server::daily_report;
use core_server::db;
use core_server::parser::LineParser;
use core_server::reboot_mgr::{self, RebootDecision};
use core_server::relay_push;
use core_server::state::AppState;
use tempfile::TempDir;

const DEFAULT_REGEX: &str =
    r"^(?P<state>ALARM|TROUBL|SUPERVISORY|CLEAR)\s+(?P<desc>.+?)\s+(?P<addr>L\d{2}[DM]\d{3})\b";

#[tokio::test]
async fn reboot_safety_gates_daily_report_and_outbound_queue() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("all_phases.db");
    let db_url = format!("sqlite://{}?mode=rwc", db_path.display());

    let pool = db::connect_and_migrate(&db_url).await.unwrap();
    let buildings = vec![BuildingConfig {
        id: 1,
        display_name: "Building 1".into(),
        tcp_host: "127.0.0.1".into(),
        tcp_port: 4999,
    }];
    db::seed_buildings(&pool, &buildings).await.unwrap();

    // Seed two utility machines; weekday 0 (Sun) matches 2026-12-20 03:30 Asia/Ho_Chi_Minh (2026-12-19 20:30 UTC)
    let now_utc = Utc.with_ymd_and_hms(2026, 12, 19, 20, 30, 0).unwrap();
    let tz = chrono_tz::Asia::Ho_Chi_Minh;

    db::upsert_machine_heartbeat(
        &pool,
        "pc_bldg_1",
        Some("Bldg 1 PC"),
        Some("windows"),
        Some("10.50.0.21"),
        Some("0.1.0"),
        12.0,
        40.0,
        8.5, // low disk warning (<10 GB)
        3600,
        now_utc.timestamp(),
    )
    .await
    .unwrap();
    sqlx::query("UPDATE utility_machines SET assigned_weekday = 0 WHERE machine_id = 'pc_bldg_1'")
        .execute(&pool)
        .await
        .unwrap();

    let parser = LineParser::new(DEFAULT_REGEX, "SYSTEM RESET").unwrap();
    let state = AppState::new(pool.clone(), parser, &[1]);

    // 1. Daily report includes low-disk warning & scheduled reboot
    let report = daily_report::compile_daily_report(&state, tz, now_utc)
        .await
        .unwrap();
    assert_eq!(report.machines_online, 1);
    assert_eq!(report.low_disk_warnings.len(), 1);
    assert!(report.next_scheduled_reboot.is_some());

    // 2. Dry-run reboot triggers inside window when healthy
    let cfg = RebootCoordinatorConfig {
        enabled: true,
        dry_run: true,
        default_window_start: "03:00".into(),
        default_window_end: "04:00".into(),
        countdown_secs: 30,
    };
    let decision = reboot_mgr::evaluate_reboot_cycle(&state, &cfg, tz, now_utc)
        .await
        .unwrap();
    assert_eq!(
        decision,
        RebootDecision::Trigger {
            machine_id: "pc_bldg_1".into(),
            countdown_secs: 30,
            dry_run: true,
        }
    );

    // 3. Active FIRE immediately blocks reboot
    state
        .handle_panel_line(1, "ALARM SMOKE LOBBY L01D001")
        .await
        .unwrap();
    let blocked = reboot_mgr::evaluate_reboot_cycle(&state, &cfg, tz, now_utc)
        .await
        .unwrap();
    assert_eq!(blocked, RebootDecision::DeferredActiveAlert);

    // 4. Clear fire, mark machine already rebooted today -> 1-PC/day limit enforced
    state
        .handle_panel_line(1, "SYSTEM RESET BLDG 1")
        .await
        .unwrap();
    sqlx::query("UPDATE utility_machines SET last_reboot_at = ? WHERE machine_id = 'pc_bldg_1'")
        .bind(now_utc.timestamp())
        .execute(&pool)
        .await
        .unwrap();
    let limited = reboot_mgr::evaluate_reboot_cycle(&state, &cfg, tz, now_utc)
        .await
        .unwrap();
    assert_eq!(limited, RebootDecision::DeferredDailyLimitReached);

    // 5. Outbound queue stores JSON payloads for store-and-forward retry
    let qid = relay_push::enqueue_payload(&pool, r#"{"type":"HEARTBEAT"}"#)
        .await
        .unwrap();
    assert!(qid > 0);
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM outbound_queue")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 1);
}
