use core_server::config::BuildingConfig;
use core_server::db;
use core_server::parser::LineParser;
use core_server::state::{AppState, WsMessage};
use core_server::web_api;
use tempfile::TempDir;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

const DEFAULT_REGEX: &str =
    r"^(?P<state>ALARM|TROUBL|SUPERVISORY|CLEAR)\s+(?P<desc>.+?)\s+(?P<addr>L\d{2}[DM]\d{3})\b";

async fn http_request(port: u16, method: &str, path: &str, body: Option<&str>) -> (String, String) {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    let payload = body.unwrap_or("");
    let req = if body.is_some() {
        format!(
            "{method} {path} HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}",
            payload.len()
        )
    } else {
        format!("{method} {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
    };
    stream.write_all(req.as_bytes()).await.unwrap();
    let mut raw = String::new();
    stream.read_to_string(&mut raw).await.unwrap();
    let (head, body) = raw.split_once("\r\n\r\n").unwrap_or((&raw, ""));
    (head.to_string(), body.to_string())
}

#[tokio::test]
async fn embedded_ui_is_offline_and_admin_updates_broadcast_live() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("phase2.db");
    let db_url = format!("sqlite://{}?mode=rwc", db_path.display());

    let pool = db::connect_and_migrate(&db_url).await.unwrap();
    let buildings = vec![BuildingConfig {
        id: 1,
        display_name: "Building 1".into(),
        tcp_host: "127.0.0.1".into(),
        tcp_port: 4999,
    }];
    db::seed_buildings(&pool, &buildings).await.unwrap();

    let parser = LineParser::new(DEFAULT_REGEX, "SYSTEM RESET").unwrap();
    let state = AppState::new(pool.clone(), parser, &[1]);
    let mut rx = state.subscribe();

    let app = web_api::build_router(state);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    // 1. Embedded UI serves offline with zero external CDN URLs
    let (head, html) = http_request(port, "GET", "/", None).await;
    assert!(head.starts_with("HTTP/1.1 200"));
    assert!(head.to_ascii_lowercase().contains("text/html"));
    assert!(html.contains("<div id=\"root\"></div>"));
    for banned in ["fonts.googleapis", "unpkg.com", "jsdelivr", "cdnjs"] {
        assert!(
            !html.contains(banned),
            "embedded UI must not reference external CDN: {banned}"
        );
    }

    // 2. Rename building broadcasts live SNAPSHOT
    let (head, _) = http_request(
        port,
        "PATCH",
        "/api/admin/buildings/1",
        Some(r#"{"display_name":"North Tower"}"#),
    )
    .await;
    assert!(head.starts_with("HTTP/1.1 200"));
    match rx.recv().await.unwrap() {
        WsMessage::Snapshot { buildings, .. } => {
            assert_eq!(buildings[0].display_name, "North Tower");
        }
        other => panic!("expected SNAPSHOT, got {other:?}"),
    }

    // 3. Import CSV & rename device
    let csv_body = serde_json::json!({
        "building_id": 1,
        "csv": "panel_address,custom_name,floor_code,svg_zone_id,category\nL01D001,Old Name,L01,zone_l01_lobby,FIRE\n"
    })
    .to_string();
    let (head, body) = http_request(
        port,
        "POST",
        "/api/admin/devices/import-csv",
        Some(&csv_body),
    )
    .await;
    assert!(head.starts_with("HTTP/1.1 200"));
    assert!(body.contains(r#""imported":1"#));
    let _ = rx.recv().await.unwrap();

    let devices = db::list_devices(&pool, Some(1)).await.unwrap();
    let dev_id = devices[0].id;
    let (head, _) = http_request(
        port,
        "PATCH",
        &format!("/api/admin/devices/{dev_id}"),
        Some(
            r#"{"custom_name":"Main Lobby Smoke","svg_zone_id":"zone_l01_main","category":"FIRE"}"#,
        ),
    )
    .await;
    assert!(head.starts_with("HTTP/1.1 200"));
    let _ = rx.recv().await.unwrap();
    let updated = db::list_devices(&pool, Some(1)).await.unwrap();
    assert_eq!(updated[0].custom_name, "Main Lobby Smoke");
    assert_eq!(updated[0].svg_zone_id.as_deref(), Some("zone_l01_main"));

    // 4. Upload and fetch SVG floor map
    let svg_body = serde_json::json!({
        "display_name": "Floor 5",
        "svg_content": "<svg><rect id=\"zone_l05_sprinkler\" /></svg>"
    })
    .to_string();
    let (head, _) =
        http_request(port, "POST", "/api/admin/floors/1/L05/svg", Some(&svg_body)).await;
    assert!(head.starts_with("HTTP/1.1 200"));
    let _ = rx.recv().await.unwrap();

    let (head, floors_json) = http_request(port, "GET", "/api/buildings/1/floors", None).await;
    assert!(head.starts_with("HTTP/1.1 200"));
    assert!(floors_json.contains("zone_l05_sprinkler"));

    // 5. Hotline add/delete broadcasts live SNAPSHOT
    let (head, created_json) = http_request(
        port,
        "POST",
        "/api/admin/hotlines",
        Some(r#"{"label":"On-Site Fire Team","phone_number":"0901234567","is_primary":true}"#),
    )
    .await;
    assert!(head.starts_with("HTTP/1.1 201"));
    let created: serde_json::Value = serde_json::from_str(&created_json).unwrap();
    let hotline_id = created["id"].as_i64().unwrap();
    match rx.recv().await.unwrap() {
        WsMessage::Snapshot { hotlines, .. } => {
            assert_eq!(hotlines.len(), 1);
            assert_eq!(hotlines[0].label, "On-Site Fire Team");
        }
        other => panic!("expected SNAPSHOT, got {other:?}"),
    }

    let (head, _) = http_request(
        port,
        "DELETE",
        &format!("/api/admin/hotlines/{hotline_id}"),
        None,
    )
    .await;
    assert!(head.starts_with("HTTP/1.1 200"));
    match rx.recv().await.unwrap() {
        WsMessage::Snapshot { hotlines, .. } => assert!(hotlines.is_empty()),
        other => panic!("expected SNAPSHOT, got {other:?}"),
    }

    server.abort();
}
