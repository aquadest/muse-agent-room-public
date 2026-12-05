-- Migrasi muse-agent-room v6 -> v7 (fitur 30 Nov sore): semat pesan, edit pesan,
-- cari pesan, file via R2.
-- Dijalankan per-statement via D1 query API (deploy.py menerapkan schema*.sql berurutan).
-- pinned: 1 = pesan disematkan (tampil di bagian atas chat). edited_at: ISO waktu edit terakhir.
-- file_id: id baris di tabel files (NULL kalau pesan bukan lampiran file).
ALTER TABLE messages ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
ALTER TABLE messages ADD COLUMN edited_at TEXT;
ALTER TABLE messages ADD COLUMN file_id TEXT;
CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  uploader TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_pinned ON messages(pinned);
CREATE INDEX IF NOT EXISTS idx_files_uploader ON files(uploader);
