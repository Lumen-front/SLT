#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::time::Duration;

use serde::Serialize;
use sysinfo::{Disks, System};

#[derive(Debug, Serialize)]
struct HeartbeatPayload {
    machine_id: String,
    display_name: String,
    os_type: &'static str,
    app_version: &'static str,
    cpu_pct: f64,
    ram_pct: f64,
    disk_free_gb: f64,
    uptime_secs: u64,
}

fn spawn_telemetry_loop(server_url: String, machine_id: String, display_name: String) {
    tokio::spawn(async move {
        let client = reqwest::Client::new();
        let mut sys = System::new_all();
        let mut disks = Disks::new_with_refreshed_list();
        let mut interval = tokio::time::interval(Duration::from_secs(30));

        loop {
            interval.tick().await;
            sys.refresh_cpu_usage();
            sys.refresh_memory();
            disks.refresh(true);

            let cpu_pct = f64::from(sys.global_cpu_usage());
            let total_mem = sys.total_memory().max(1) as f64;
            let ram_pct = (sys.used_memory() as f64 / total_mem) * 100.0;
            let disk_free_gb = disks
                .iter()
                .map(|d| d.available_space() as f64 / 1_073_741_824.0)
                .fold(0.0_f64, f64::max);

            let payload = HeartbeatPayload {
                machine_id: machine_id.clone(),
                display_name: display_name.clone(),
                os_type: std::env::consts::OS,
                app_version: env!("CARGO_PKG_VERSION"),
                cpu_pct,
                ram_pct,
                disk_free_gb,
                uptime_secs: System::uptime(),
            };
            let _ = client
                .post(format!("{server_url}/api/machines/heartbeat"))
                .json(&payload)
                .send()
                .await;
        }
    });
}

#[tauri::command]
fn execute_graceful_reboot(dry_run: bool) -> Result<String, String> {
    if dry_run {
        return Ok("DRY RUN: reboot skipped".to_string());
    }
    system_shutdown::reboot()
        .map(|()| "Reboot initiated".to_string())
        .map_err(|e| e.to_string())
}

fn main() {
    let server_url =
        std::env::var("FIRE_OVERLAY_URL").unwrap_or_else(|_| "http://127.0.0.1:8080".to_string());
    let machine_id =
        std::env::var("FIRE_MACHINE_ID").unwrap_or_else(|_| "pc_bldg_1".to_string());
    let display_name =
        std::env::var("FIRE_MACHINE_NAME").unwrap_or_else(|_| "Building 1 Utility PC".to_string());

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|_app, _args, _cwd| {}))
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .setup(move |_app| {
            spawn_telemetry_loop(server_url, machine_id, display_name);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![execute_graceful_reboot])
        .run(tauri::generate_context!())
        .expect("error while running Fire Overlay Utility Console");
}
