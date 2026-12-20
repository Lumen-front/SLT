use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, Query, State};
use axum::http::{StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, patch, post};
use axum::{Json, Router};
use chrono::Utc;
use rust_embed::Embed;
use serde::Deserialize;
use serde_json::json;
use tower_http::cors::{Any, CorsLayer};
use tracing::warn;

use crate::daily_report;
use crate::db;
use crate::state::AppState;

#[derive(Embed)]
#[folder = "../../web-ui/dist"]
struct WebAssets;

pub fn build_router(state: AppState) -> Router {
    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any);

    Router::new()
        .route("/healthz", get(healthz))
        .route("/ws", get(ws_handler))
        .route("/api/events", get(get_events))
        .route("/api/buildings", get(get_buildings))
        .route("/api/buildings/{id}/floors", get(get_building_floors))
        .route("/api/devices", get(get_devices))
        .route("/api/hotlines", get(get_hotlines))
        .route("/api/machines", get(get_machines))
        .route("/api/machines/heartbeat", post(post_machine_heartbeat))
        .route("/api/admin/buildings/{id}", patch(patch_building))
        .route("/api/admin/devices/{id}", patch(patch_device))
        .route("/api/admin/devices/import-csv", post(post_import_csv))
        .route(
            "/api/admin/floors/{building_id}/{floor_code}/svg",
            post(post_floor_svg),
        )
        .route(
            "/api/admin/machines/shuffle-reboots",
            post(post_shuffle_reboots),
        )
        .route("/api/admin/hotlines", post(post_hotline))
        .route("/api/admin/hotlines/{id}", delete(delete_hotline))
        .route("/api/report/daily", get(get_daily_report))
        .fallback(serve_embedded_ui)
        .layer(cors)
        .with_state(state)
}

async fn healthz(State(state): State<AppState>) -> impl IntoResponse {
    match state.build_snapshot().await {
        Ok(_) => (StatusCode::OK, Json(json!({ "status": "ok" }))),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "status": "error", "error": err.to_string() })),
        ),
    }
}

async fn ws_handler(ws: WebSocketUpgrade, State(state): State<AppState>) -> Response {
    ws.on_upgrade(move |socket| handle_ws_client(socket, state))
}

async fn handle_ws_client(mut socket: WebSocket, state: AppState) {
    let mut rx = state.subscribe();

    if let Ok(snapshot) = state.build_snapshot().await
        && let Ok(payload) = serde_json::to_string(&snapshot)
        && socket.send(Message::Text(payload.into())).await.is_err()
    {
        return;
    }

    loop {
        tokio::select! {
            msg = rx.recv() => {
                match msg {
                    Ok(ws_msg) => {
                        if let Ok(payload) = serde_json::to_string(&ws_msg)
                            && socket.send(Message::Text(payload.into())).await.is_err()
                        {
                            break;
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(skipped)) => {
                        warn!(skipped, "websocket client lagged; sending fresh snapshot");
                        if let Ok(snapshot) = state.build_snapshot().await
                            && let Ok(payload) = serde_json::to_string(&snapshot)
                            && socket.send(Message::Text(payload.into())).await.is_err()
                        {
                            break;
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                }
            }
            incoming = socket.recv() => {
                match incoming {
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Ok(Message::Ping(data))) => {
                        if socket.send(Message::Pong(data)).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(_)) => {}
                    Some(Err(_)) => break,
                }
            }
        }
    }
}

#[derive(Debug, Deserialize)]
struct EventsQuery {
    limit: Option<i64>,
    building_id: Option<i64>,
}

async fn get_events(
    State(state): State<AppState>,
    Query(query): Query<EventsQuery>,
) -> impl IntoResponse {
    match db::list_events(state.pool(), query.limit.unwrap_or(100), query.building_id).await {
        Ok(rows) => (StatusCode::OK, Json(json!(rows))),
        Err(err) => api_err(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}

async fn get_buildings(State(state): State<AppState>) -> impl IntoResponse {
    match state.build_snapshot().await {
        Ok(snap) => (StatusCode::OK, Json(json!(snap))),
        Err(err) => api_err(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}

async fn get_building_floors(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> impl IntoResponse {
    match db::list_floors(state.pool(), id).await {
        Ok(rows) => (StatusCode::OK, Json(json!(rows))),
        Err(err) => api_err(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}

#[derive(Debug, Deserialize)]
struct DevicesQuery {
    building_id: Option<i64>,
}

async fn get_devices(
    State(state): State<AppState>,
    Query(query): Query<DevicesQuery>,
) -> impl IntoResponse {
    match db::list_devices(state.pool(), query.building_id).await {
        Ok(rows) => (StatusCode::OK, Json(json!(rows))),
        Err(err) => api_err(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}

async fn get_hotlines(State(state): State<AppState>) -> impl IntoResponse {
    match db::list_hotlines(state.pool()).await {
        Ok(rows) => (StatusCode::OK, Json(json!(rows))),
        Err(err) => api_err(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}

async fn get_machines(State(state): State<AppState>) -> impl IntoResponse {
    match db::list_machines(state.pool()).await {
        Ok(rows) => (StatusCode::OK, Json(json!(rows))),
        Err(err) => api_err(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}

#[derive(Debug, Deserialize)]
struct HeartbeatRequest {
    machine_id: String,
    display_name: Option<String>,
    os_type: Option<String>,
    ip_address: Option<String>,
    app_version: Option<String>,
    cpu_pct: f64,
    ram_pct: f64,
    disk_free_gb: f64,
    uptime_secs: i64,
}

async fn post_machine_heartbeat(
    State(state): State<AppState>,
    Json(req): Json<HeartbeatRequest>,
) -> impl IntoResponse {
    let now = Utc::now().timestamp();
    match db::upsert_machine_heartbeat(
        state.pool(),
        &req.machine_id,
        req.display_name.as_deref(),
        req.os_type.as_deref(),
        req.ip_address.as_deref(),
        req.app_version.as_deref(),
        req.cpu_pct,
        req.ram_pct,
        req.disk_free_gb,
        req.uptime_secs,
        now,
    )
    .await
    {
        Ok(()) => {
            let _ = state.broadcast_snapshot().await;
            (StatusCode::OK, Json(json!({ "ok": true })))
        }
        Err(err) => api_err(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}

#[derive(Debug, Deserialize)]
struct RenameBuildingRequest {
    display_name: String,
}

async fn patch_building(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    Json(req): Json<RenameBuildingRequest>,
) -> impl IntoResponse {
    let name = req.display_name.trim();
    if name.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "display_name must not be empty" })),
        );
    }
    match db::rename_building(state.pool(), id, name).await {
        Ok(0) => (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "building not found" })),
        ),
        Ok(_) => {
            let _ = state.broadcast_snapshot().await;
            (StatusCode::OK, Json(json!({ "ok": true })))
        }
        Err(err) => api_err(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}

#[derive(Debug, Deserialize)]
struct UpdateDeviceRequest {
    custom_name: Option<String>,
    floor_code: Option<String>,
    svg_zone_id: Option<String>,
    category: Option<String>,
}

async fn patch_device(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    Json(req): Json<UpdateDeviceRequest>,
) -> impl IntoResponse {
    let category = req.category.as_deref().map(str::to_ascii_uppercase);
    if let Some(ref cat) = category
        && !matches!(cat.as_str(), "FIRE" | "SUPPRESSION" | "SYSTEM")
    {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "category must be FIRE, SUPPRESSION, or SYSTEM" })),
        );
    }
    match db::update_device(
        state.pool(),
        id,
        req.custom_name.as_deref(),
        req.floor_code.as_deref(),
        req.svg_zone_id.as_deref(),
        category.as_deref(),
    )
    .await
    {
        Ok(0) => (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "device not found" })),
        ),
        Ok(_) => {
            let _ = state.broadcast_snapshot().await;
            (StatusCode::OK, Json(json!({ "ok": true })))
        }
        Err(err) => api_err(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}

#[derive(Debug, Deserialize)]
struct ImportCsvRequest {
    building_id: i64,
    csv: String,
}

async fn post_import_csv(
    State(state): State<AppState>,
    Json(req): Json<ImportCsvRequest>,
) -> impl IntoResponse {
    match db::upsert_devices_csv(state.pool(), req.building_id, &req.csv).await {
        Ok(count) => {
            let _ = state.broadcast_snapshot().await;
            (StatusCode::OK, Json(json!({ "imported": count })))
        }
        Err(err) => api_err(StatusCode::BAD_REQUEST, err),
    }
}

#[derive(Debug, Deserialize)]
struct UploadSvgRequest {
    display_name: Option<String>,
    svg_content: String,
}

async fn post_floor_svg(
    State(state): State<AppState>,
    Path((building_id, floor_code)): Path<(i64, String)>,
    Json(req): Json<UploadSvgRequest>,
) -> impl IntoResponse {
    let display = req.display_name.as_deref().unwrap_or(&floor_code);
    match db::upsert_floor_svg(
        state.pool(),
        building_id,
        &floor_code,
        display,
        &req.svg_content,
    )
    .await
    {
        Ok(()) => {
            let _ = state.broadcast_snapshot().await;
            (StatusCode::OK, Json(json!({ "ok": true })))
        }
        Err(err) => api_err(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}

#[derive(Debug, Deserialize)]
struct CreateHotlineRequest {
    label: String,
    phone_number: String,
    #[serde(default)]
    is_primary: bool,
    #[serde(default)]
    receive_lte_sms: bool,
    #[serde(default)]
    receive_lte_call: bool,
}

async fn post_hotline(
    State(state): State<AppState>,
    Json(req): Json<CreateHotlineRequest>,
) -> impl IntoResponse {
    let label = req.label.trim();
    let phone = req.phone_number.trim();
    if label.is_empty() || phone.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "label and phone_number are required" })),
        );
    }
    match db::insert_hotline(
        state.pool(),
        label,
        phone,
        req.is_primary,
        req.receive_lte_sms,
        req.receive_lte_call,
    )
    .await
    {
        Ok(id) => {
            let _ = state.broadcast_snapshot().await;
            (StatusCode::CREATED, Json(json!({ "id": id, "ok": true })))
        }
        Err(err) => api_err(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}

async fn delete_hotline(State(state): State<AppState>, Path(id): Path<i64>) -> impl IntoResponse {
    match db::delete_hotline(state.pool(), id).await {
        Ok(0) => (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "hotline not found" })),
        ),
        Ok(_) => {
            let _ = state.broadcast_snapshot().await;
            (StatusCode::OK, Json(json!({ "ok": true })))
        }
        Err(err) => api_err(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}

async fn post_shuffle_reboots(State(state): State<AppState>) -> impl IntoResponse {
    match db::shuffle_machine_weekdays(state.pool()).await {
        Ok(assignments) => {
            let _ = state.broadcast_snapshot().await;
            (StatusCode::OK, Json(json!({ "assignments": assignments })))
        }
        Err(err) => api_err(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}

async fn get_daily_report(State(state): State<AppState>) -> impl IntoResponse {
    let tz = chrono_tz::Asia::Ho_Chi_Minh;
    match daily_report::compile_daily_report(&state, tz, Utc::now()).await {
        Ok(report) => (StatusCode::OK, Json(json!(report))),
        Err(err) => api_err(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}

async fn serve_embedded_ui(uri: Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    let requested = if path.is_empty() { "index.html" } else { path };

    if let Some(content) = WebAssets::get(requested) {
        let mime = mime_guess::from_path(requested).first_or_octet_stream();
        return ([(header::CONTENT_TYPE, mime.as_ref())], content.data).into_response();
    }

    if let Some(index) = WebAssets::get("index.html") {
        return (
            [(header::CONTENT_TYPE, "text/html; charset=utf-8")],
            index.data,
        )
            .into_response();
    }

    (StatusCode::NOT_FOUND, "UI assets not bundled").into_response()
}

fn api_err(status: StatusCode, err: anyhow::Error) -> (StatusCode, Json<serde_json::Value>) {
    (status, Json(json!({ "error": err.to_string() })))
}
