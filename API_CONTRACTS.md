# API & Data Contracts

## 1. Local WebSocket (`ws://<manager-ip>:8080/ws`)
All 5 building Tauri apps and the Manager PC subscribe to this endpoint.

### Server -> Client Messages
* **Full Snapshot (sent immediately on connect):**
```json
{
  "type": "SNAPSHOT",
  "buildings": [
    {
      "id": 1,
      "display_name": "Building 1",
      "comm_status": "ONLINE",
      "overall_status": "NORMAL",
      "active_alerts": []
    }
  ],
  "machines": [
    {
      "machine_id": "pc_bldg_1",
      "display_name": "Bldg 1 Utility PC",
      "status": "ONLINE",
      "cpu_pct": 12.4,
      "ram_pct": 41.2,
      "disk_free_gb": 118.5,
      "uptime_secs": 259200,
      "assigned_weekday": 1
    }
  ],
  "lte": {
    "registered": true,
    "csq": 24,
    "last_checked_at": 1766228400
  },
  "hotlines": [
    { "id": 1, "label": "On-Site Fire Team", "phone_number": "0901234567", "is_primary": true }
  ]
}
```

* **Live Event Broadcast:**
```json
{
  "type": "PANEL_EVENT",
  "building_id": 2,
  "state": "ALARM",
  "category": "SUPPRESSION",
  "floor_code": "L05",
  "svg_zone_id": "zone_l05_sprinkler",
  "panel_address": "L07M005",
  "custom_name": "Floor 5 Sprinkler Waterflow",
  "raw_line": "ALARM WATERFLOW BLDG 2 FLOOR 05 SPRINKLER L07M005",
  "timestamp": 1766228412
}
```

* **Staggered Reboot Command (targeted to 1 machine_id):**
```json
{
  "type": "REBOOT_COMMAND",
  "target_machine_id": "pc_bldg_3",
  "countdown_secs": 30,
  "dry_run": false
}
```

---

## 2. Local REST API (`http://<manager-ip>:8080/api/...`)
* `POST /api/machines/heartbeat` — Called every 30s by each Tauri utility PC with `sysinfo` metrics.
* `GET /api/buildings/:id/floors` — Returns floor list + raw SVG content.
* `PATCH /api/admin/buildings/:id` — Rename building (requires Admin PIN token).
* `PATCH /api/admin/devices/:id` — Rename node, reassign floor/SVG zone/category.
* `POST /api/admin/devices/import-csv` — Bulk upsert 8-loop device mapping.
* `POST /api/admin/floors/:building_id/:floor_code/svg` — Upload/replace 2D SVG map.
* `POST /api/admin/machines/shuffle-reboots` — Assigns randomized non-overlapping weekdays.
* `GET /api/events?limit=100&building_id=...` — Paginated SQLite audit log.

---

## 3. Outbound Push to Cloudflare Worker (`POST /ingest`)
* **Headers:**
  * `Content-Type: application/json`
  * `X-Timestamp: <unix_epoch_secs>`
  * `X-Signature: <hex(HMAC-SHA256(hmac_secret, X-Timestamp + "." + raw_body))>`
* **Payload Types:** `HEARTBEAT`, `PANEL_EVENT`, `STATE_SYNC`, `DAILY_REPORT`.
* Worker rejects any request whose `X-Timestamp` is skewed by >60s or whose HMAC fails.
