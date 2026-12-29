#!/usr/bin/env python3
"""Daily maintenance for quark-api-proxy SQLite DB:
- Online backup via SQLite backup API (keeps last 7 daily copies)
- Prune presence entries older than 7 days
"""
import glob
import json
import os
import sqlite3
import time

DB_PATH = "/srv/services/quark-api-proxy/data/rtdb.sqlite"
BACKUP_DIR = "/srv/services/quark-api-proxy/data/backups"
KEEP_BACKUPS = 7
SEVEN_DAYS_MS = 7 * 86400 * 1000

os.makedirs(BACKUP_DIR, exist_ok=True)
stamp = time.strftime("%Y%m%d")
backup_path = os.path.join(BACKUP_DIR, f"rtdb-{stamp}.sqlite")

src = sqlite3.connect(DB_PATH)
dst = sqlite3.connect(backup_path)
with dst:
    src.backup(dst)
dst.close()

# Keep only last KEEP_BACKUPS daily backups
backups = sorted(glob.glob(os.path.join(BACKUP_DIR, "rtdb-*.sqlite")))
for old in backups[:-KEEP_BACKUPS]:
    os.remove(old)

# Prune stale presence heartbeats (> 7 days)
now_ms = int(time.time() * 1000)
cur = src.cursor()
row = cur.execute("SELECT value FROM rtdb_nodes WHERE root='presence'").fetchone()
if row:
    p = json.loads(row[0])
    kept = {
        k: v for k, v in p.items()
        if isinstance(v, dict)
        and isinstance(v.get("lastSeen"), (int, float))
        and (now_ms - v["lastSeen"]) <= SEVEN_DAYS_MS
    }
    if len(kept) < len(p):
        cur.execute(
            "UPDATE rtdb_nodes SET value=?, updated_at=? WHERE root='presence'",
            (json.dumps(kept), now_ms),
        )
        src.commit()
        print(f"pruned presence: {len(p)} -> {len(kept)}")
src.close()
print(f"backup ok: {backup_path}")
