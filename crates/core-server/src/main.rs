use std::path::PathBuf;

use anyhow::Result;
use clap::Parser;
use core_server::config::AppConfig;
use core_server::db;
use core_server::parser::LineParser;
use core_server::reboot_mgr;
use core_server::relay_push;
use core_server::state::AppState;
use core_server::tcp_reader;
use core_server::web_api;
use tokio::net::TcpListener;
use tracing::info;
use tracing_subscriber::EnvFilter;

#[derive(Debug, Parser)]
#[command(
    name = "core-server",
    about = "Multi-Building Notifier N-6000 Overlay Core"
)]
struct Args {
    /// Path to TOML configuration file
    #[arg(short, long, default_value = "config.toml")]
    config: PathBuf,
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    let args = Args::parse();
    let cfg = AppConfig::load_from_path(&args.config)?;
    let pool = db::connect_and_migrate(&cfg.server.database_url).await?;
    db::seed_buildings(&pool, &cfg.buildings).await?;

    let parser = LineParser::new(&cfg.parser.event_regex, &cfg.parser.reset_keyword)?;
    let building_ids: Vec<i64> = cfg.buildings.iter().map(|b| b.id).collect();
    let state = AppState::new(pool, parser, &building_ids);

    let _readers = tcp_reader::spawn_panel_readers(
        &cfg.buildings,
        cfg.parser.comm_loss_timeout_secs,
        state.clone(),
    );
    let _reboot_task = reboot_mgr::spawn_reboot_coordinator(
        state.clone(),
        cfg.reboot_coordinator.clone(),
        cfg.server.timezone.clone(),
    );
    let _relay_task = relay_push::spawn_relay_worker(state.pool().clone(), cfg.cloudflare_relay);

    let app = web_api::build_router(state);
    let listener = TcpListener::bind(&cfg.server.bind_addr).await?;
    info!(bind = %cfg.server.bind_addr, "core-server listening");

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await?;

    info!("core-server stopped cleanly");
    Ok(())
}

async fn shutdown_signal() {
    let _ = tokio::signal::ctrl_c().await;
}
