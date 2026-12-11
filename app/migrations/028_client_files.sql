-- 028: Per-client file and folder storage (per site via CLIENT_FILES_ENABLED). Additive only.
-- One level of folders; files with folder_id NULL sit at the client root. Chunks are 512 KiB BLOBs.

CREATE TABLE IF NOT EXISTS client_folders (
  id          TEXT PRIMARY KEY,
  client_id   INTEGER NOT NULL,
  name        TEXT NOT NULL,
  created_by  INTEGER,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE(client_id, name COLLATE NOCASE)
);

CREATE INDEX IF NOT EXISTS client_folders_client ON client_folders(client_id);

CREATE TABLE IF NOT EXISTS client_files (
  id            TEXT PRIMARY KEY,
  client_id     INTEGER NOT NULL,
  folder_id     TEXT NULL,
  filename      TEXT NOT NULL,
  mime          TEXT NOT NULL,
  ext           TEXT NOT NULL,
  size          INTEGER NOT NULL,
  content_hash  TEXT NOT NULL,
  status        TEXT NOT NULL CHECK(status IN ('uploading', 'ready')),
  chunk_count   INTEGER NOT NULL,
  uploaded_by   INTEGER,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS client_files_client ON client_files(client_id);
CREATE INDEX IF NOT EXISTS client_files_folder ON client_files(folder_id);
CREATE INDEX IF NOT EXISTS client_files_status ON client_files(status);

CREATE TABLE IF NOT EXISTS client_file_chunks (
  file_id TEXT NOT NULL,
  seq     INTEGER NOT NULL,
  bytes   BLOB NOT NULL,
  PRIMARY KEY(file_id, seq)
);
