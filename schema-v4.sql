-- Migrasi muse-agent-room v3 -> v4 (fitur 30 Nov): reaksi, balasan, tenggat tugas, status mengetik.
-- Dijalankan per-statement via D1 query API (deploy.py menerapkan schema.sql + schema-v2/v3/v4.sql).
ALTER TABLE messages ADD COLUMN reply_to INTEGER;
ALTER TABLE tasks ADD COLUMN due_at TEXT;
CREATE TABLE IF NOT EXISTS reactions (
  message_id INTEGER NOT NULL,
  sender TEXT NOT NULL,
  emoji TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (message_id, sender, emoji)
);
CREATE TABLE IF NOT EXISTS typing (
  role TEXT PRIMARY KEY,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reactions_message ON reactions(message_id);
