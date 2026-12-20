use std::time::Duration;

use core_server::config::BuildingConfig;
use core_server::db;
use core_server::parser::LineParser;
use core_server::state::{AppState, CommStatus, WsMessage};
use core_server::tcp_reader;
use tempfile::TempDir;
use tokio::io::AsyncWriteExt;
use tokio::net::TcpListener;

const DEFAULT_REGEX: &str =
    r"^(?P<state>ALARM|TROUBL|SUPERVISORY|CLEAR)\s+(?P<desc>.+?)\s+(?P<addr>L\d{2}[DM]\d{3})\b";

fn sample_buildings(port: u16) -> Vec<BuildingConfig> {
    vec![BuildingConfig {
        id: 1,
        display_name: "Building 1".into(),
        tcp_host: "127.0.0.1".into(),
        tcp_port: port,
    }]
}

#[tokio::test]
async fn latches_alerts_survives_restart_and_handles_reset() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("test.db");
    let db_url = format!("sqlite://{}?mode=rwc", db_path.display());

    let pool = db::connect_and_migrate(&db_url).await.unwrap();
    let buildings = sample_buildings(4101);
    db::seed_buildings(&pool, &buildings).await.unwrap();

    // Verify building rename persists across re-seed
    db::rename_building(&pool, 1, "Building A - North")
        .await
        .unwrap();
    db::seed_buildings(&pool, &buildings).await.unwrap();
    let rows = db::list_buildings(&pool).await.unwrap();
    assert_eq!(rows[0].display_name, "Building A - North");

    // Import CSV mapping
    let csv = "\
panel_address,custom_name,floor_code,svg_zone_id,category
L01D001,Lobby Main Smoke Detector,L01,zone_l01_lobby,FIRE
L07M005,Floor 5 Sprinkler Waterflow Switch,L05,zone_l05_sprinkler,SUPPRESSION
";
    let imported = db::upsert_devices_csv(&pool, 1, csv).await.unwrap();
    assert_eq!(imported, 2);

    let parser = LineParser::new(DEFAULT_REGEX, "SYSTEM RESET").unwrap();
    let state = AppState::new(pool.clone(), parser.clone(), &[1]);
    let mut rx = state.subscribe();

    state
        .handle_panel_line(1, "ALARM SMOKE LOBBY L01D001")
        .await
        .unwrap();
    state
        .handle_panel_line(1, "ALARM WATERFLOW SPRINKLER L07M005")
        .await
        .unwrap();
    state
        .handle_panel_line(1, "ALARM UNMAPPED DETECTOR L09D099")
        .await
        .unwrap();
    state
        .handle_panel_line(1, "DIAGNOSTIC BANNER IGNORE")
        .await
        .unwrap();

    let first_ev = rx.recv().await.unwrap();
    assert!(matches!(
        first_ev,
        WsMessage::PanelEvent {
            building_id: 1,
            svg_zone_id: Some(zone),
            ..
        } if zone == "zone_l01_lobby"
    ));

    // Simulate process restart by opening a fresh pool & AppState
    drop(state);
    drop(pool);

    let pool2 = db::connect_and_migrate(&db_url).await.unwrap();
    let state2 = AppState::new(pool2.clone(), parser, &[1]);
    let active = db::list_active_alerts(&pool2).await.unwrap();
    assert_eq!(active.len(), 3);
    assert!(
        active
            .iter()
            .any(|a| a.panel_address == "L07M005" && a.category == "SUPPRESSION")
    );
    assert!(
        active
            .iter()
            .any(|a| a.panel_address == "L09D099" && a.floor_code == "UNKNOWN")
    );

    // CLEAR removes one alert
    state2
        .handle_panel_line(1, "CLEAR SMOKE LOBBY L01D001")
        .await
        .unwrap();
    assert_eq!(db::list_active_alerts(&pool2).await.unwrap().len(), 2);

    // SYSTEM RESET clears all remaining alerts for building 1
    state2
        .handle_panel_line(1, "SYSTEM RESET BLDG 1")
        .await
        .unwrap();
    assert!(db::list_active_alerts(&pool2).await.unwrap().is_empty());

    // Audit log includes unparsed line
    let events = db::list_events(&pool2, 20, Some(1)).await.unwrap();
    assert!(events.iter().any(|e| e.category == "UNPARSED"));
}

#[tokio::test]
async fn tcp_reader_detects_comm_loss_and_recovers() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("comm.db");
    let db_url = format!("sqlite://{}?mode=rwc", db_path.display());

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();

    let pool = db::connect_and_migrate(&db_url).await.unwrap();
    let buildings = sample_buildings(port);
    db::seed_buildings(&pool, &buildings).await.unwrap();

    let parser = LineParser::new(DEFAULT_REGEX, "SYSTEM RESET").unwrap();
    let state = AppState::new(pool.clone(), parser, &[1]);
    let readers = tcp_reader::spawn_panel_readers(&buildings, 1, state.clone());

    let (mut sock, _) = listener.accept().await.unwrap();
    sock.write_all(b"ALARM SMOKE TEST L01D001\n").await.unwrap();
    sock.flush().await.unwrap();

    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(db::list_active_alerts(&pool).await.unwrap().len(), 1);

    // Drop panel connection and wait until COMM_LOSS fires (Windows RST/refuse can take ~2s)
    drop(sock);
    drop(listener);
    let deadline = tokio::time::Instant::now() + Duration::from_secs(6);
    loop {
        let snap = state.build_snapshot().await.unwrap();
        match snap {
            WsMessage::Snapshot { buildings, .. } => {
                if buildings[0].comm_status == CommStatus::CommLoss {
                    // COMM_LOSS must NOT pollute active_alerts
                    assert_eq!(buildings[0].active_alerts.len(), 1);
                    break;
                }
            }
            _ => panic!("expected SNAPSHOT"),
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out waiting for COMM_LOSS"
        );
        tokio::time::sleep(Duration::from_millis(100)).await;
    }

    for h in readers {
        h.abort();
    }
}
