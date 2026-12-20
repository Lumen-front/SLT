use std::path::Path;

use anyhow::{Context, Result};
use serde::Deserialize;

#[derive(Debug, Clone, Deserialize)]
pub struct AppConfig {
    pub server: ServerConfig,
    pub parser: ParserConfig,
    #[serde(default)]
    pub buildings: Vec<BuildingConfig>,
    #[serde(default)]
    pub lte_modem: LteModemConfig,
    #[serde(default)]
    pub cloudflare_relay: CloudflareRelayConfig,
    #[serde(default)]
    pub daily_report: DailyReportConfig,
    #[serde(default)]
    pub reboot_coordinator: RebootCoordinatorConfig,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ServerConfig {
    pub bind_addr: String,
    pub database_url: String,
    #[serde(default = "default_timezone")]
    pub timezone: String,
    #[serde(default)]
    pub admin_pin_hash: String,
}

fn default_timezone() -> String {
    "Asia/Ho_Chi_Minh".to_string()
}

#[derive(Debug, Clone, Deserialize)]
pub struct ParserConfig {
    pub event_regex: String,
    #[serde(default = "default_reset_keyword")]
    pub reset_keyword: String,
    #[serde(default = "default_comm_loss_timeout")]
    pub comm_loss_timeout_secs: u64,
}

fn default_reset_keyword() -> String {
    "SYSTEM RESET".to_string()
}

fn default_comm_loss_timeout() -> u64 {
    10
}

#[derive(Debug, Clone, Deserialize)]
pub struct BuildingConfig {
    pub id: i64,
    pub display_name: String,
    pub tcp_host: String,
    #[serde(default = "default_tcp_port")]
    pub tcp_port: u16,
}

fn default_tcp_port() -> u16 {
    4001
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct LteModemConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub serial_port: String,
    #[serde(default = "default_baud_rate")]
    pub baud_rate: u32,
    #[serde(default = "default_health_interval")]
    pub health_check_interval_secs: u64,
}

fn default_baud_rate() -> u32 {
    115_200
}

fn default_health_interval() -> u64 {
    300
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct CloudflareRelayConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub worker_url: String,
    #[serde(default)]
    pub hmac_secret: String,
    #[serde(default = "default_heartbeat_interval")]
    pub heartbeat_interval_secs: u64,
    #[serde(default = "default_retry_interval")]
    pub retry_interval_secs: u64,
}

fn default_heartbeat_interval() -> u64 {
    60
}

fn default_retry_interval() -> u64 {
    10
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct DailyReportConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_report_time")]
    pub send_time_hhmm: String,
    #[serde(default)]
    pub send_via_zalo: bool,
    #[serde(default)]
    pub send_via_lte_sms: bool,
}

fn default_report_time() -> String {
    "07:30".to_string()
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct RebootCoordinatorConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_true")]
    pub dry_run: bool,
    #[serde(default = "default_window_start")]
    pub default_window_start: String,
    #[serde(default = "default_window_end")]
    pub default_window_end: String,
    #[serde(default = "default_countdown_secs")]
    pub countdown_secs: u64,
}

fn default_true() -> bool {
    true
}

fn default_window_start() -> String {
    "03:00".to_string()
}

fn default_window_end() -> String {
    "04:00".to_string()
}

fn default_countdown_secs() -> u64 {
    30
}

impl AppConfig {
    /// Loads and validates configuration from a TOML file.
    pub fn load_from_path(path: impl AsRef<Path>) -> Result<Self> {
        let path = path.as_ref();
        let raw = std::fs::read_to_string(path)
            .with_context(|| format!("failed to read config file {}", path.display()))?;
        let cfg: Self = toml::from_str(&raw)
            .with_context(|| format!("failed to parse TOML config {}", path.display()))?;
        cfg.validate()?;
        Ok(cfg)
    }

    fn validate(&self) -> Result<()> {
        anyhow::ensure!(
            !self.server.bind_addr.trim().is_empty(),
            "server.bind_addr must not be empty"
        );
        anyhow::ensure!(
            !self.server.database_url.trim().is_empty(),
            "server.database_url must not be empty"
        );
        anyhow::ensure!(
            !self.buildings.is_empty(),
            "at least one [[buildings]] entry is required"
        );
        anyhow::ensure!(
            self.parser.comm_loss_timeout_secs > 0,
            "parser.comm_loss_timeout_secs must be > 0"
        );
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_config_example_toml() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../config.example.toml");
        let cfg = AppConfig::load_from_path(path).expect("config.example.toml should parse");
        assert_eq!(cfg.buildings.len(), 5);
        assert_eq!(cfg.parser.comm_loss_timeout_secs, 10);
        assert_eq!(cfg.parser.reset_keyword, "SYSTEM RESET");
    }
}
