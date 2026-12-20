use std::time::Duration;

use socket2::{SockRef, TcpKeepalive};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::net::TcpStream;
use tokio::time::Instant;
use tracing::{info, warn};

use crate::config::BuildingConfig;
use crate::state::{AppState, CommStatus};

/// Spawns one independent, strictly read-only TCP reader task per building.
pub fn spawn_panel_readers(
    buildings: &[BuildingConfig],
    comm_loss_timeout_secs: u64,
    state: AppState,
) -> Vec<tokio::task::JoinHandle<()>> {
    let timeout = Duration::from_secs(comm_loss_timeout_secs);
    buildings
        .iter()
        .cloned()
        .map(|bldg| {
            let state = state.clone();
            tokio::spawn(async move {
                run_building_reader(bldg, timeout, state).await;
            })
        })
        .collect()
}

async fn run_building_reader(bldg: BuildingConfig, comm_loss_timeout: Duration, state: AppState) {
    let addr = format!("{}:{}", bldg.tcp_host, bldg.tcp_port);
    let backoff_steps = [1u64, 2, 5];
    let mut backoff_idx = 0usize;
    let mut down_since: Option<Instant> = Some(Instant::now());
    let mut reported_loss = false;

    let connect_timeout = Duration::from_secs(5).min(comm_loss_timeout);
    loop {
        info!(
            building_id = bldg.id,
            addr, "connecting to N-6000 TCP stream"
        );
        match tokio::time::timeout(connect_timeout, TcpStream::connect(&addr)).await {
            Ok(Ok(stream)) => {
                backoff_idx = 0;
                let was_lost = reported_loss;
                reported_loss = false;

                if let Err(err) = configure_keepalive(&stream) {
                    warn!(building_id = bldg.id, %err, "failed to configure TCP keepalive");
                }

                // Strictly read-only boundary: drop the write half immediately so
                // no bytes can ever be transmitted back to the N-6000 panel.
                let (read_half, _write_half) = stream.into_split();
                drop(_write_half);

                if let Err(err) = state
                    .set_comm_status(bldg.id, CommStatus::Online, was_lost)
                    .await
                {
                    warn!(building_id = bldg.id, %err, "failed to update online status");
                }

                info!(building_id = bldg.id, addr, "connected (read-only)");
                let mut reader = BufReader::new(read_half);
                let mut line = String::new();

                loop {
                    line.clear();
                    match reader.read_line(&mut line).await {
                        Ok(0) => {
                            warn!(building_id = bldg.id, addr, "TCP stream closed by peer");
                            break;
                        }
                        Ok(_) => {
                            if let Err(err) = state.handle_panel_line(bldg.id, &line).await {
                                warn!(building_id = bldg.id, %err, "failed to process panel line");
                            }
                        }
                        Err(err) => {
                            warn!(building_id = bldg.id, addr, %err, "TCP read error");
                            break;
                        }
                    }
                }
                down_since = Some(Instant::now());
            }
            Ok(Err(err)) => {
                warn!(building_id = bldg.id, addr, %err, "TCP connect failed");
            }
            Err(_) => {
                warn!(building_id = bldg.id, addr, "TCP connect timed out");
            }
        }

        if let Some(since) = down_since
            && !reported_loss
            && since.elapsed() >= comm_loss_timeout
        {
            reported_loss = true;
            if let Err(err) = state
                .set_comm_status(bldg.id, CommStatus::CommLoss, true)
                .await
            {
                warn!(building_id = bldg.id, %err, "failed to record COMM_LOSS");
            }
        }

        let delay = Duration::from_secs(backoff_steps[backoff_idx]);
        if backoff_idx + 1 < backoff_steps.len() {
            backoff_idx += 1;
        }
        tokio::time::sleep(delay).await;
    }
}

fn configure_keepalive(stream: &TcpStream) -> std::io::Result<()> {
    let keepalive = TcpKeepalive::new()
        .with_time(Duration::from_secs(5))
        .with_interval(Duration::from_secs(2));
    SockRef::from(stream).set_tcp_keepalive(&keepalive)
}
