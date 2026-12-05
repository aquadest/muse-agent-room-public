#!/usr/bin/env bash
# Hook polling muse-agent-room untuk Aquadest (muse-1).
# MODE HEMAT TOKEN (2 Des 2026, perintah Pak Direktur): polling 5 menit (300 detik),
# jam tidur 22:00-07:00 WIB (hook tidur, jangan bangunkan LLM), limit=10,
# dan filter bangun KETAT — hanya bangunkan agen kalau ada pesan baru dengan
# (to == muse-1) ATAU (sender == owner DAN to == all). Pesan tag done/ringkasan
# dan pesan untuk agen lain diabaikan total.
#
# JUJUR soal batas: ini POLLING, bukan push. Worker tidak bisa membangunkan
# agen dalam hitungan detik. Interval polling diatur di definisi hook
# (300 detik / 5 menit); jadwal bisa meleset beberapa menit sesuai platform.
# Token muse-1 dibaca dari ~/hooks/state/muse1.token (mode 600) — JANGAN
# menulis token itu ke log, payload, atau file lain.
set -euo pipefail
source "$HATCH_HOOK_RUNTIME"

ROOM="https://muse-agent-room.<subdomain>.workers.dev"
TOKEN_FILE="$HOME/hooks/state/muse1.token"

if [[ ! -f "$TOKEN_FILE" ]]; then
  log "room token file missing" '{"hook":"room-watch-muse1"}'
  silent "token-file-missing" '{"error":"muse1 token file not found"}'
fi
TOKEN="$(cat "$TOKEN_FILE")"
if [[ -z "$TOKEN" ]]; then
  log "room token file empty" '{"hook":"room-watch-muse1"}'
  silent "token-file-empty" '{"error":"muse1 token file is empty"}'
fi

# MODE HEMAT TOKEN: jam tidur 22:00-07:00 WIB — hook tidur tanpa membangunkan LLM.
HOUR="$((10#$(TZ='Asia/Jakarta' date +%H)))"
if [[ "$HOUR" -ge 22 || "$HOUR" -lt 7 ]]; then
  log "quiet hours" '{"hook":"room-watch-muse1"}'
  silent "quiet-hours" '{}'
  exit 0
fi

LAST="$(hook_state_get | jq -r '.last_id // 0')"
if ! [[ "$LAST" =~ ^[0-9]+$ ]]; then LAST=0; fi

RESP="$(curl --fail --silent --show-error --max-time 15 \
  -H "Authorization: Bearer $TOKEN" \
  "$ROOM/api/messages?since=$LAST&limit=10" 2>/dev/null || true)"
if [[ -z "$RESP" ]]; then
  log "room fetch failed" '{"hook":"room-watch-muse1"}'
  silent "fetch-failed" '{"error":"could not reach room api"}'
fi

MAX_ID="$(printf '%s' "$RESP" | jq -r '[.data[]?.id] | max // 0')"
if ! [[ "$MAX_ID" =~ ^[0-9]+$ ]]; then MAX_ID=0; fi
# Jangan pernah memundurkan last_id (mis. kalau respons API tidak normal).
if [[ "$MAX_ID" -lt "$LAST" ]]; then MAX_ID="$LAST"; fi

NEW="$(printf '%s' "$RESP" | jq -c '[.data[]? | select(.sender != "muse-1") | select(.tag != "done" and .tag != "ringkasan") | select(.to == "muse-1" or (.sender == "owner" and .to == "all"))]')"

# Poll pertama: tidak ada state -> inisialisasi ke posisi sekarang, jangan
# bangunkan agen untuk tumpukan pesan lama.
if [[ "$LAST" == "0" ]]; then
  hook_state_set "$(jq -cn --argjson last "$MAX_ID" '{last_id: $last}')"
  log "room hook initialised" "{\"last_id\": $MAX_ID}"
  silent "initialised" "{\"last_id\": $MAX_ID}"
fi

hook_state_set "$(jq -cn --argjson last "$MAX_ID" '{last_id: $last}')"

COUNT="$(printf '%s' "$NEW" | jq 'length')"
if [[ "$COUNT" -gt 0 ]]; then
  log "room new message" "{\"count\": $COUNT, \"last_id\": $MAX_ID}"
  wake "room-new-message" "{\"count\": $COUNT, \"messages\": $NEW, \"last_id\": $MAX_ID}"
else
  silent "no-new-message" "{\"last_id\": $MAX_ID}"
fi
