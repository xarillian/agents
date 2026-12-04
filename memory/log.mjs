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
CREATE TABLE IF NOT EXISTS facts (
  id INTEGER PRIMARY KEY,
  project TEXT NOT NULL,
  fact TEXT NOT NULL,
  written_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  superseded_by INTEGER REFERENCES facts(id)
);
CREATE TABLE IF NOT EXISTS fact_sources (
  fact_id INTEGER NOT NULL REFERENCES facts(id) ON DELETE CASCADE,
  event_id INTEGER NOT NULL REFERENCES events(id),
  PRIMARY KEY (fact_id, event_id)
);
CREATE VIRTUAL TABLE IF NOT EXISTS facts_fts USING fts5(
  fact, content='facts', content_rowid='id', tokenize='porter unicode61'
);
CREATE TRIGGER IF NOT EXISTS facts_fts_insert AFTER INSERT ON facts BEGIN
  INSERT INTO facts_fts (rowid, fact) VALUES (new.id, new.fact);
END;
CREATE TRIGGER IF NOT EXISTS facts_fts_delete AFTER DELETE ON facts BEGIN
  INSERT INTO facts_fts (facts_fts, rowid, fact) VALUES ('delete', old.id, old.fact);
END;
CREATE TRIGGER IF NOT EXISTS facts_fts_update AFTER UPDATE ON facts BEGIN
  INSERT INTO facts_fts (facts_fts, rowid, fact) VALUES ('delete', old.id, old.fact);
  INSERT INTO facts_fts (rowid, fact) VALUES (new.id, new.fact);
END;
CREATE TABLE IF NOT EXISTS accesses (
  fact_id INTEGER NOT NULL REFERENCES facts(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (fact_id, session_id)
);
CREATE TABLE IF NOT EXISTS fact_changes (
  fact_id INTEGER NOT NULL,
  project TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS facts_changed AFTER UPDATE ON facts BEGIN
  INSERT INTO fact_changes (fact_id, project) VALUES (old.id, old.project);
END;
CREATE TRIGGER IF NOT EXISTS facts_deleted AFTER DELETE ON facts BEGIN
  INSERT INTO fact_changes (fact_id, project) VALUES (old.id, old.project);
END;
`;

/** Where a fact applies to every project rather than one. */
export const EVERYWHERE = "everywhere";

export function openLog(path) {
  mkdirSync(dirname(path), { recursive: true });
  const log = new DatabaseSync(path);
  // Every live session's hooks write here, so a writer waits its turn instead of failing.
  log.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  log.exec(SCHEMA);
  addMissingColumns(log);
  return log;
}

/** Logs made before `superseded_by` existed gain it, so no fact is lost to a rebuilt table. */
function addMissingColumns(log) {
  const columns = log.prepare("PRAGMA table_info(facts)").all().map(({ name }) => name);
  if (!columns.includes("superseded_by")) log.exec("ALTER TABLE facts ADD COLUMN superseded_by INTEGER REFERENCES facts(id)");
}

/** A fact as it stands in the log, with the events it cites, or null when there is none. */
export function factOf(log, id) {
  const fact = log.prepare("SELECT id, project, fact, written_at, superseded_by FROM facts WHERE id = ?").get(id);
  if (!fact) return null;
  return { ...fact, sources: sourcesOf(log, id) };
}

export function sourcesOf(log, factId) {
  return log.prepare("SELECT event_id FROM fact_sources WHERE fact_id = ? ORDER BY event_id").all(factId).map(({ event_id }) => event_id);
}

export function transaction(log, work) {
  log.exec("BEGIN IMMEDIATE");
  try {
    work();
    log.exec("COMMIT");
  } catch (error) {
    log.exec("ROLLBACK");
    throw error;
  }
}
