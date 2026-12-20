use std::io::{Read, Write};
use std::time::Duration;

use anyhow::{Context, Result};
use chrono::Utc;
use tracing::{info, warn};

/// Transport abstraction so AT-command logic can be tested without physical hardware.
pub trait ModemTransport: Send {
    fn send_at(&mut self, cmd: &str) -> Result<String>;
}

/// Real serialport-backed LTE modem transport (Quectel EC25 / SIMCom SIM7600).
#[derive(Debug)]
pub struct SerialModemTransport {
    port: Box<dyn serialport::SerialPort>,
}

impl SerialModemTransport {
    pub fn open(port_name: &str, baud_rate: u32) -> Result<Self> {
        let port = serialport::new(port_name, baud_rate)
            .timeout(Duration::from_secs(3))
            .open()
            .with_context(|| format!("failed to open LTE modem serial port {port_name}"))?;
        Ok(Self { port })
    }
}

impl ModemTransport for SerialModemTransport {
    fn send_at(&mut self, cmd: &str) -> Result<String> {
        let line = format!("{cmd}\r\n");
        self.port.write_all(line.as_bytes())?;
        self.port.flush()?;
        let mut buf = [0u8; 512];
        let n = self.port.read(&mut buf)?;
        Ok(String::from_utf8_lossy(&buf[..n]).to_string())
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LteHealth {
    pub registered: bool,
    pub csq: Option<i32>,
    pub checked_at: i64,
}

#[derive(Debug)]
pub struct LteModem<T: ModemTransport> {
    transport: T,
}

impl<T: ModemTransport> LteModem<T> {
    pub fn new(transport: T) -> Self {
        Self { transport }
    }

    pub fn check_health(&mut self) -> Result<LteHealth> {
        let csq_resp = self.transport.send_at("AT+CSQ")?;
        let creg_resp = self.transport.send_at("AT+CREG?")?;
        let csq = parse_csq(&csq_resp);
        let registered = parse_creg(&creg_resp);
        let health = LteHealth {
            registered,
            csq,
            checked_at: Utc::now().timestamp(),
        };
        info!(registered = health.registered, ?health.csq, "LTE health checked");
        Ok(health)
    }

    /// Sends a plain ASCII SMS via AT+CMGF=1 / AT+CMGS.
    pub fn send_sms(&mut self, phone: &str, message: &str) -> Result<()> {
        let ascii: String = message.chars().filter(|c| c.is_ascii()).collect();
        let _ = self.transport.send_at("AT+CMGF=1")?;
        let prompt = self.transport.send_at(&format!("AT+CMGS=\"{phone}\""))?;
        if prompt.contains("ERROR") {
            warn!(phone, prompt, "modem rejected AT+CMGS");
            anyhow::bail!("modem rejected SMS command for {phone}");
        }
        let body = format!("{ascii}\x1A");
        let resp = self.transport.send_at(&body)?;
        if resp.contains("ERROR") {
            anyhow::bail!("modem failed to transmit SMS body to {phone}");
        }
        info!(phone, "LTE SMS dispatched");
        Ok(())
    }

    /// Initiates a voice ring via ATD<phone>;
    pub fn dial_voice(&mut self, phone: &str) -> Result<()> {
        let resp = self.transport.send_at(&format!("ATD{phone};"))?;
        if resp.contains("ERROR") {
            anyhow::bail!("modem rejected voice dial for {phone}");
        }
        info!(phone, "LTE voice alert initiated");
        Ok(())
    }
}

pub fn parse_csq(resp: &str) -> Option<i32> {
    let idx = resp.find("+CSQ:")?;
    let rest = resp[idx + 5..].trim();
    let num = rest.split(',').next()?.trim().parse::<i32>().ok()?;
    if num == 99 { None } else { Some(num) }
}

pub fn parse_creg(resp: &str) -> bool {
    let Some(idx) = resp.find("+CREG:") else {
        return false;
    };
    let line = resp[idx + 6..].lines().next().unwrap_or("").trim();
    let mut parts = line.split(',');
    let _mode = parts.next();
    matches!(parts.next().map(str::trim), Some("1" | "5"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;

    struct MockModem {
        responses: VecDeque<String>,
        sent: Vec<String>,
    }

    impl ModemTransport for MockModem {
        fn send_at(&mut self, cmd: &str) -> Result<String> {
            self.sent.push(cmd.to_string());
            Ok(self.responses.pop_front().unwrap_or_else(|| "OK".into()))
        }
    }

    #[test]
    fn parses_csq_creg_and_sends_sms_and_call() {
        let mock = MockModem {
            responses: VecDeque::from([
                "+CSQ: 24,99\r\nOK\r\n".into(),
                "+CREG: 0,1\r\nOK\r\n".into(),
                "> ".into(),
                "+CMGS: 12\r\nOK\r\n".into(),
                "OK\r\n".into(),
            ]),
            sent: Vec::new(),
        };
        let mut modem = LteModem::new(mock);
        let health = modem.check_health().unwrap();
        assert!(health.registered);
        assert_eq!(health.csq, Some(24));

        modem.send_sms("0901234567", "FIRE BLDG 1 L01D001").unwrap();
        modem.dial_voice("0901234567").unwrap();
        assert_eq!(parse_csq("+CSQ: 99,99"), None);
        assert!(!parse_creg("+CREG: 0,2"));
    }
}
