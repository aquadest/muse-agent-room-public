#!/usr/bin/env python3
"""Backup harian Ruang Rapat (muse-agent-room).
- Ambil semua pesan (paginasi ?since, limit 200), tugas, dan daftar file via API ruangan.
- Simpan JSON snapshot lokal di ~/workspace/muse-agent-room/backups/ + blob file di subfolder tanggal.
- Unggah JSON ke Google Drive folder "Ruang Rapat" (best-effort; kegagalan Drive tidak menggagalkan backup lokal).
- Cek total ukuran file KV: kalau >= 80% dari 1 GB dan belum pernah diperingatkan, kirim pesan alert ke ruangan (to owner) + catat state; kalau sudah di bawah 80%, reset state.
- Hapus snapshot lokal lebih tua dari 30 hari.
Keluar 0 bila backup lokal sukses; cetak satu baris ringkasan terakhir.
"""
import json, os, re, subprocess, sys, time
from datetime import datetime, timedelta, timezone

import requests

ROOM = "https://muse-agent-room.<subdomain>.workers.dev"
TOKEN = open("/home/hatch/hooks/state/muse1.token").read().strip()
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36"}
H = {"Authorization": "Bearer " + TOKEN, **UA}
BASE = "/home/hatch/workspace/muse-agent-room/backups"
KV_LIMIT = 1024 * 1024 * 1024  # 1 GB gratis Workers KV
WARN_PCT = 80.0
STATE = os.path.join(BASE, "storage-warned.json")
DRIVE_CLI = "/opt/hatch/bin/hatch_gws_cli"

def api(method, path, **kw):
    for i in range(3):
        try:
            r = requests.request(method, ROOM + path, headers=H, timeout=30, **kw)
            if r.status_code < 500:
                return r
        except requests.RequestException:
            pass
        time.sleep(3)
    raise RuntimeError(f"API {method} {path} gagal 3x")

def main():
    today = datetime.now(timezone(timedelta(hours=7))).strftime("%Y-%m-%d")
    day_dir = os.path.join(BASE, today)
    os.makedirs(day_dir, exist_ok=True)

    # 1. Semua pesan (paginasi)
    messages, since = [], 0
    while True:
        r = api("GET", f"/api/messages?since={since}&limit=200&mark_read=0")
        assert r.status_code == 200, f"GET messages {r.status_code}: {r.text[:200]}"
        batch = r.json().get("data", [])
        messages.extend(batch)
        if len(batch) < 200:
            break
        since = batch[-1]["id"]

    # 2. Tugas + daftar file
    r = api("GET", "/api/tasks?limit=200")
    assert r.status_code == 200, f"GET tasks {r.status_code}"
    tasks = r.json().get("data", [])
    r = api("GET", "/api/files?limit=100")
    assert r.status_code == 200, f"GET files {r.status_code}"
    files = r.json().get("data", [])

    # 3. Blob file (kalau ada) ke subfolder tanggal
    total_bytes = 0
    files_dir = os.path.join(day_dir, "files")
    for f in files:
        total_bytes += f.get("size", 0)
        safe = re.sub(r"[^A-Za-z0-9._-]+", "_", f["name"])[:120]
        dest = os.path.join(files_dir, f"{f['id']}_{safe}")
        if not os.path.exists(dest):
            os.makedirs(files_dir, exist_ok=True)
            r = api("GET", f"/api/files/{f['id']}")
            assert r.status_code == 200, f"GET file {f['id']} {r.status_code}"
            with open(dest, "wb") as fh:
                fh.write(r.content)

    pct = total_bytes / KV_LIMIT * 100
    snap = {
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "exported_at_wib": datetime.now(timezone(timedelta(hours=7))).isoformat(),
        "source": ROOM,
        "messages": messages,
        "tasks": tasks,
        "files": files,
        "storage": {"total_bytes": total_bytes, "limit_bytes": KV_LIMIT, "pct": round(pct, 2)},
    }
    json_path = os.path.join(day_dir, f"ruang-rapat-backup-{today}.json")
    with open(json_path, "w") as fh:
        json.dump(snap, fh, ensure_ascii=False)

    # 4. Prune snapshot lokal > 30 hari
    cutoff = datetime.now() - timedelta(days=30)
    for name in os.listdir(BASE):
        p = os.path.join(BASE, name)
        if os.path.isdir(p) and re.match(r"^\d{4}-\d{2}-\d{2}$", name):
            try:
                if datetime.strptime(name, "%Y-%m-%d") < cutoff:
                    subprocess.run(["rm", "-rf", p], check=True)
            except ValueError:
                pass

    # 5. Unggah JSON ke Drive (best-effort)
    drive_ok, drive_note = False, ""
    try:
        folder = subprocess.run(
            [DRIVE_CLI, "drive", "files", "list", "--params",
             json.dumps({"q": "name = 'Ruang Rapat' and mimeType = 'application/vnd.google-apps.folder' and trashed=false", "pageSize": 5})],
            capture_output=True, text=True, timeout=60)
        fl = json.loads(folder.stdout).get("files", []) if folder.returncode == 0 else []
        if fl:
            folder_id = fl[0]["id"]
        else:
            c = subprocess.run(
                [DRIVE_CLI, "drive", "files", "create", "--params", '{"ignoreDefaultVisibility":true}',
                 "--json", json.dumps({"name": "Ruang Rapat", "mimeType": "application/vnd.google-apps.folder", "parents": ["root"]})],
                capture_output=True, text=True, timeout=60)
            folder_id = json.loads(c.stdout).get("id") if c.returncode == 0 else None
            if not folder_id:
                raise RuntimeError("gagal membuat folder Drive: " + c.stdout[:200] + c.stderr[:200])
        up = subprocess.run(
            [DRIVE_CLI, "drive", "+upload", json_path, "--parent", folder_id,
             "--name", f"ruang-rapat-backup-{today}.json"],
            capture_output=True, text=True, timeout=120)
        if up.returncode == 0:
            drive_ok = True
        else:
            drive_note = (up.stdout + up.stderr)[:200]
    except Exception as e:
        drive_note = str(e)[:200]

    # 6. Peringatan penyimpanan KV >= 80% (sekali per pelintasan)
    warned = {}
    if os.path.exists(STATE):
        try:
            warned = json.load(open(STATE))
        except Exception:
            warned = {}
    if pct >= WARN_PCT and not warned.get("warned"):
        msg = (f"Penyimpanan file ruangan sudah {pct:.0f}% dari batas gratis 1 GB "
               f"({total_bytes/1048576:.0f} MB dari {len(files)} file). "
               "Unggahan file akan gagal kalau penuh — hapus file lama yang tidak dipakai atau unduh dulu sebagai arsip.")
        r = api("POST", "/api/messages", json={"to": "owner", "content": msg, "tag": "alert"})
        if r.status_code in (200, 201):
            json.dump({"warned": True, "pct": round(pct, 2), "at": today}, open(STATE, "w"))
    elif pct < WARN_PCT and warned.get("warned"):
        json.dump({"warned": False, "pct": round(pct, 2), "at": today}, open(STATE, "w"))

    print(f"BACKUP_OK messages={len(messages)} tasks={len(tasks)} files={len(files)} "
          f"storage={total_bytes}B ({pct:.1f}%) drive={'ok' if drive_ok else 'gagal: ' + drive_note} local={json_path}")
    return 0

if __name__ == "__main__":
    sys.exit(main())
