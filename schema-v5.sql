-- Migrasi muse-agent-room v4 -> v5 (fitur 30 Nov): foto di pesan.
-- Dijalankan per-statement via D1 query API (deploy.py menerapkan schema*.sql berurutan).
-- image = data URL gambar (data:image/...), sudah diperkecil di sisi pengirim (maks ~300KB).
ALTER TABLE messages ADD COLUMN image TEXT;
