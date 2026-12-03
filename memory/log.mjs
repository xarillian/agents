import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  harness TEXT NOT NULL,
  project TEXT NOT NULL,
  cwd TEXT NOT NULL,
  parent_session_id TEXT,
  started_at TEXT,
  ended_at TEXT
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  seq INTEGER NOT NULL,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  tool TEXT,
  call_id TEXT,
  content TEXT NOT NULL,
  UNIQUE (session_id, seq)
);
CREATE INDEX IF NOT EXISTS events_by_call ON events (session_id, call_id);
CREATE VIRTUAL TABLE IF NOT EXISTS events_fts USING fts5(
  content, content='events', content_rowid='id', tokenize='porter unicode61'
);
CREATE TRIGGER IF NOT EXISTS events_fts_insert AFTER INSERT ON events BEGIN
  INSERT INTO events_fts (rowid, content) VALUES (new.id, new.content);
END;
CREATE TABLE IF NOT EXISTS watermarks (
  source TEXT PRIMARY KEY,
  offset INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS reads (
  event_id INTEGER NOT NULL REFERENCES events(id),
  session_id TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (event_id, session_id)
);
`;

export function openLog(path) {
  mkdirSync(dirname(path), { recursive: true });
  const log = new DatabaseSync(path);
  // Every live session's hooks write here, so a writer waits its turn instead of failing.
  log.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  log.exec(SCHEMA);
  return log;
}

export function openLogReadOnly(path) {
  return new DatabaseSync(path, { readOnly: true });
}

export function transaction(log, work) {
  log.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    log.exec("COMMIT");
    return result;
  } catch (error) {
    log.exec("ROLLBACK");
    throw error;
  }
}
