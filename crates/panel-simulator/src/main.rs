use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use anyhow::Result;
use clap::Parser;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;
use tokio::sync::{Mutex, broadcast};
use tracing::{info, warn};
use tracing_subscriber::EnvFilter;

#[derive(Debug, Parser)]
#[command(
    name = "panel-simulator",
    about = "Simulates 5 Honeywell Notifier N-6000 TCP printer streams"
)]
struct Args {
    /// Host IP to bind simulated TCP ports
    #[arg(long, default_value = "127.0.0.1")]
    host: String,

    /// Base TCP port for Building 1 (Buildings 1..=5 use base..base+4)
    #[arg(long, default_value_t = 4001)]
    base_port: u16,

    /// Run a scripted verification scenario and exit
    #[arg(long)]
    scenario: bool,

    /// Delay between scenario steps in seconds
    #[arg(long, default_value_t = 2)]
    step_delay_secs: u64,
}

#[derive(Debug, Clone)]
struct BuildingBus {
    tx: broadcast::Sender<String>,
    dropped: Arc<Mutex<bool>>,
    clients: Arc<Mutex<usize>>,
}

impl BuildingBus {
    fn new() -> Self {
        let (tx, _) = broadcast::channel(64);
        Self {
            tx,
            dropped: Arc::new(Mutex::new(false)),
            clients: Arc::new(Mutex::new(0)),
        }
    }

    async fn emit(&self, line: String) {
        if *self.dropped.lock().await {
            warn!(line, "building link is dropped; line not transmitted");
            return;
        }
        let _ = self.tx.send(line);
    }

    async fn set_dropped(&self, drop_link: bool) {
        *self.dropped.lock().await = drop_link;
        if drop_link {
            let _ = self.tx.send("__DROP__".to_string());
        }
    }
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    let args = Args::parse();
    let mut buses = HashMap::new();

    for bldg in 1..=5u16 {
        let bus = BuildingBus::new();
        let port = args.base_port + (bldg - 1);
        let addr = format!("{}:{port}", args.host);
        let listener = TcpListener::bind(&addr).await?;
        info!(building_id = bldg, %addr, "listening");

        let bus_clone = bus.clone();
        tokio::spawn(async move {
            accept_loop(bldg, listener, bus_clone).await;
        });
        buses.insert(bldg, bus);
    }

    if args.scenario {
        run_scenario(&buses, Duration::from_secs(args.step_delay_secs)).await;
        return Ok(());
    }

    run_repl(&buses).await
}

async fn accept_loop(building_id: u16, listener: TcpListener, bus: BuildingBus) {
    loop {
        match listener.accept().await {
            Ok((mut socket, peer)) => {
                if *bus.dropped.lock().await {
                    drop(socket);
                    continue;
                }
                info!(building_id, %peer, "client connected");
                *bus.clients.lock().await += 1;
                let mut rx = bus.tx.subscribe();
                let clients = Arc::clone(&bus.clients);
                tokio::spawn(async move {
                    while let Ok(msg) = rx.recv().await {
                        if msg == "__DROP__" {
                            info!(building_id, %peer, "simulating link drop");
                            break;
                        }
                        let payload = format!("{msg}\r\n");
                        if socket.write_all(payload.as_bytes()).await.is_err() {
                            break;
                        }
                    }
                    *clients.lock().await = clients.lock().await.saturating_sub(1);
                    info!(building_id, %peer, "client disconnected");
                });
            }
            Err(err) => {
                warn!(building_id, %err, "accept error");
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
        }
    }
}

async fn run_scenario(buses: &HashMap<u16, BuildingBus>, delay: Duration) {
    info!("starting automated Phase 1 scenario");
    tokio::time::sleep(delay).await;

    let b1 = &buses[&1];
    let b2 = &buses[&2];

    info!("step 1: Building 1 FIRE ALARM");
    b1.emit("ALARM SMOKE LOBBY BLDG 1 L01D001".into()).await;
    tokio::time::sleep(delay).await;

    info!("step 2: Building 2 WATERFLOW SUPPRESSION");
    b2.emit("ALARM WATERFLOW BLDG 2 FLOOR 05 SPRINKLER L07M005".into())
        .await;
    tokio::time::sleep(delay).await;

    info!("step 3: Building 1 CLEAR");
    b1.emit("CLEAR SMOKE LOBBY BLDG 1 L01D001".into()).await;
    tokio::time::sleep(delay).await;

    info!("step 4: Building 2 SYSTEM RESET");
    b2.emit("SYSTEM RESET BLDG 2".into()).await;
    tokio::time::sleep(delay).await;

    info!("step 5: Building 3 drop link (COMM_LOSS simulation)");
    buses[&3].set_dropped(true).await;
    tokio::time::sleep(Duration::from_secs(12)).await;

    info!("step 6: Building 3 restore link");
    buses[&3].set_dropped(false).await;
    tokio::time::sleep(delay).await;

    info!("scenario complete");
}

async fn run_repl(buses: &HashMap<u16, BuildingBus>) -> Result<()> {
    println!("Notifier N-6000 Panel Simulator REPL");
    println!("Commands:");
    println!("  alarm <1-5> [addr] [desc]      e.g. alarm 1 L01D001 Lobby Smoke");
    println!("  waterflow <1-5> [addr] [desc]  e.g. waterflow 2 L07M005 Floor 5 Sprinkler");
    println!("  trouble <1-5> [addr] [desc]    e.g. trouble 1 L02M011 Strobe Fault");
    println!("  clear <1-5> [addr] [desc]");
    println!("  reset <1-5>");
    println!("  drop <1-5> | restore <1-5>");
    println!("  status | quit");

    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    while let Some(raw) = lines.next_line().await? {
        let parts: Vec<&str> = raw.split_whitespace().collect();
        let Some(cmd) = parts.first().copied() else {
            continue;
        };
        match cmd.to_ascii_lowercase().as_str() {
            "quit" | "exit" => break,
            "status" => {
                for b in 1..=5u16 {
                    let bus = &buses[&b];
                    let dropped = *bus.dropped.lock().await;
                    let clients = *bus.clients.lock().await;
                    println!("Building {b}: dropped={dropped}, clients={clients}");
                }
            }
            "alarm" | "waterflow" | "trouble" | "clear" => {
                let Some(bldg) = parts.get(1).and_then(|s| s.parse::<u16>().ok()) else {
                    println!("usage: {cmd} <1-5> [addr] [desc]");
                    continue;
                };
                let Some(bus) = buses.get(&bldg) else {
                    println!("invalid building id {bldg}");
                    continue;
                };
                let default_addr = if cmd.eq_ignore_ascii_case("waterflow") {
                    "L07M005"
                } else {
                    "L01D001"
                };
                let addr = parts.get(2).copied().unwrap_or(default_addr);
                let desc = if parts.len() > 3 {
                    parts[3..].join(" ")
                } else if cmd.eq_ignore_ascii_case("waterflow") {
                    format!("WATERFLOW BLDG {bldg} SPRINKLER")
                } else {
                    format!("SMOKE DETECTOR BLDG {bldg}")
                };
                let state = match cmd.to_ascii_lowercase().as_str() {
                    "alarm" | "waterflow" => "ALARM",
                    "trouble" => "TROUBL",
                    "clear" => "CLEAR",
                    _ => "ALARM",
                };
                let line = format!("{state} {desc} {addr}");
                bus.emit(line.clone()).await;
                println!("sent -> B{bldg}: {line}");
            }
            "reset" => {
                let Some(bldg) = parts.get(1).and_then(|s| s.parse::<u16>().ok()) else {
                    println!("usage: reset <1-5>");
                    continue;
                };
                if let Some(bus) = buses.get(&bldg) {
                    let line = format!("SYSTEM RESET BLDG {bldg}");
                    bus.emit(line.clone()).await;
                    println!("sent -> B{bldg}: {line}");
                }
            }
            "drop" => {
                let Some(bldg) = parts.get(1).and_then(|s| s.parse::<u16>().ok()) else {
                    println!("usage: drop <1-5>");
                    continue;
                };
                if let Some(bus) = buses.get(&bldg) {
                    bus.set_dropped(true).await;
                    println!("Building {bldg} link dropped");
                }
            }
            "restore" => {
                let Some(bldg) = parts.get(1).and_then(|s| s.parse::<u16>().ok()) else {
                    println!("usage: restore <1-5>");
                    continue;
                };
                if let Some(bus) = buses.get(&bldg) {
                    bus.set_dropped(false).await;
                    println!("Building {bldg} link restored");
                }
            }
            other => println!("unknown command: {other}"),
        }
    }
    Ok(())
}
