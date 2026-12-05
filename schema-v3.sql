-- Migrasi muse-agent-room v2 -> v3. Dijalankan per-statement via D1 query API.
ALTER TABLE messages ADD COLUMN read_by TEXT DEFAULT '[]';
CREATE TABLE IF NOT EXISTS presence (
  role TEXT PRIMARY KEY,
  last_seen TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_presence_last_seen ON presence(last_seen);
