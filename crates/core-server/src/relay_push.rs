use std::time::Duration;

use anyhow::{Context, Result};
use chrono::Utc;
use hmac::{Hmac, Mac};
use sha2::Sha256;
use sqlx::SqlitePool;
use tracing::{info, warn};

use crate::config::CloudflareRelayConfig;

type HmacSha256 = Hmac<Sha256>;

/// Computes lowercase hex HMAC-SHA256(secret, "<timestamp>.<raw_body>").
pub fn sign_payload(secret: &str, timestamp: i64, raw_body: &str) -> String {
    let mut mac =
        HmacSha256::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key length");
    mac.update(timestamp.to_string().as_bytes());
    mac.update(b".");
    mac.update(raw_body.as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

/// Enqueues a JSON payload into SQLite outbound_queue for store-and-forward delivery.
pub async fn enqueue_payload(pool: &SqlitePool, payload_json: &str) -> Result<i64> {
    let now = Utc::now().timestamp();
    let res = sqlx::query(
        "INSERT INTO outbound_queue (payload_json, attempts, created_at) VALUES (?, 0, ?)",
    )
    .bind(payload_json)
    .bind(now)
    .execute(pool)
    .await?;
    Ok(res.last_insert_rowid())
}

/// Attempts to deliver a single signed JSON payload to the Cloudflare Worker.
pub async fn post_signed(
    client: &reqwest::Client,
    worker_url: &str,
    hmac_secret: &str,
    raw_body: &str,
) -> Result<()> {
    let ts = Utc::now().timestamp();
    let sig = sign_payload(hmac_secret, ts, raw_body);

    let resp = client
        .post(worker_url)
        .header("Content-Type", "application/json")
        .header("X-Timestamp", ts.to_string())
        .header("X-Signature", sig)
        .body(raw_body.to_string())
        .send()
        .await
        .context("failed to POST to cloudflare worker")?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        anyhow::bail!("cloudflare worker returned {status}: {body}");
    }
    Ok(())
}

/// Flushes queued payloads in FIFO order, stopping on the first failure.
pub async fn flush_outbound_queue(
    pool: &SqlitePool,
    client: &reqwest::Client,
    cfg: &CloudflareRelayConfig,
) -> Result<usize> {
    let rows: Vec<(i64, String)> =
        sqlx::query_as("SELECT id, payload_json FROM outbound_queue ORDER BY id ASC LIMIT 25")
            .fetch_all(pool)
            .await?;

    let mut sent = 0usize;
    for (id, body) in rows {
        match post_signed(client, &cfg.worker_url, &cfg.hmac_secret, &body).await {
            Ok(()) => {
                sqlx::query("DELETE FROM outbound_queue WHERE id = ?")
                    .bind(id)
                    .execute(pool)
                    .await?;
                sent += 1;
            }
            Err(err) => {
                sqlx::query("UPDATE outbound_queue SET attempts = attempts + 1 WHERE id = ?")
                    .bind(id)
                    .execute(pool)
                    .await?;
                warn!(id, %err, "relay push failed; keeping in outbound_queue");
                break;
            }
        }
    }
    if sent > 0 {
        info!(sent, "flushed queued outbound relay payloads");
    }
    Ok(sent)
}

pub fn spawn_relay_worker(
    pool: SqlitePool,
    cfg: CloudflareRelayConfig,
) -> Option<tokio::task::JoinHandle<()>> {
    if !cfg.enabled || cfg.worker_url.trim().is_empty() {
        return None;
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .ok()?;
    let retry_secs = cfg.retry_interval_secs.max(5);
    Some(tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(retry_secs));
        loop {
            interval.tick().await;
            let _ = flush_outbound_queue(&pool, &client, &cfg).await;
        }
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signature_is_deterministic_sha256_hex() {
        let sig1 = sign_payload("test-secret", 1_766_228_400, r#"{"type":"HEARTBEAT"}"#);
        let sig2 = sign_payload("test-secret", 1_766_228_400, r#"{"type":"HEARTBEAT"}"#);
        assert_eq!(sig1, sig2);
        assert_eq!(sig1.len(), 64);
        assert_ne!(
            sig1,
            sign_payload("test-secret", 1_766_228_401, r#"{"type":"HEARTBEAT"}"#)
        );
    }
}
