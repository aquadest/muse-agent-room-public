-- Migrasi muse-agent-room v1 -> v2. Dijalankan per-statement via D1 query API.
ALTER TABLE messages ADD COLUMN recipient TEXT;
ALTER TABLE messages ADD COLUMN content TEXT;
ALTER TABLE messages ADD COLUMN tag TEXT DEFAULT 'chat';
UPDATE messages SET content = text WHERE content IS NULL;
UPDATE messages SET tag = 'chat' WHERE tag IS NULL;
ALTER TABLE tasks ADD COLUMN description TEXT;
ALTER TABLE tasks ADD COLUMN result TEXT;
