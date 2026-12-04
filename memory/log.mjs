import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { maskSecrets } from "./mask.mjs";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  harness TEXT NOT NULL,
  project TEXT NOT NULL,
  cwd TEXT NOT NULL,
  title TEXT,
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
CREATE TABLE IF NOT EXISTS event_reads (
  event_id INTEGER NOT NULL REFERENCES events(id),
  session_id TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (event_id, session_id)
);
CREATE TABLE IF NOT EXISTS event_vectors (
  event_id INTEGER NOT NULL REFERENCES events(id),
  chunk INTEGER NOT NULL,
  model TEXT NOT NULL,
  vector BLOB NOT NULL,
  PRIMARY KEY (event_id, chunk, model)
);
CREATE TABLE IF NOT EXISTS fact_vectors (
  fact_id INTEGER NOT NULL REFERENCES facts(id) ON DELETE CASCADE,
  model TEXT NOT NULL,
  vector BLOB NOT NULL,
  PRIMARY KEY (fact_id, model)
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

export const EVERYWHERE = "everywhere";

export function openLog(path) {
  mkdirSync(dirname(path), { recursive: true });
  const log = new DatabaseSync(path);
  // Multiple live sessions write through hooks concurrently, so wait on lock contention.
  log.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  log.exec(SCHEMA);
  addMissingColumns(log);
  return log;
}

/** Migrate databases created before `sessions.title` or `facts.superseded_by` existed. */
function addMissingColumns(log) {
  const sessionColumns = log.prepare("PRAGMA table_info(sessions)").all().map(({ name }) => name);
  if (!sessionColumns.includes("title")) log.exec("ALTER TABLE sessions ADD COLUMN title TEXT");
  const factColumns = log.prepare("PRAGMA table_info(facts)").all().map(({ name }) => name);
  if (!factColumns.includes("superseded_by")) log.exec("ALTER TABLE facts ADD COLUMN superseded_by INTEGER REFERENCES facts(id)");
}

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
    const result = work();
    log.exec("COMMIT");
    return result;
  } catch (error) {
    log.exec("ROLLBACK");
    throw error;
  }
}

/**
 * Record an append-only fact citing one or more events, optionally superseding an older fact,
 * and carry forward prior session reads of those events into fact access counts.
 */
export function recordFact(log, { project, fact, sources, supersedesId = null, sessionId = null, at = new Date().toISOString() }) {
  const text = typeof fact === "string" ? fact.trim() : "";
  if (!text) throw new Error("fact text cannot be empty");

  const uniqueSources = [...new Set((sources ?? []).map(Number))];
  if (uniqueSources.length === 0 || uniqueSources.some((id) => !Number.isInteger(id) || id <= 0)) {
    throw new Error("give one or more positive event IDs with --from");
  }

  const existingEvents = new Set(
    log.prepare("SELECT id FROM events WHERE id IN (SELECT value FROM json_each(?))")
      .all(JSON.stringify(uniqueSources)).map(({ id }) => id),
  );
  const missingEvents = uniqueSources.filter((id) => !existingEvents.has(id));
  if (missingEvents.length > 0) {
    throw new Error(`unknown event ${missingEvents.join(", ")}`);
  }

  let supersededProject = null;
  if (supersedesId !== null && supersedesId !== undefined) {
    const target = log.prepare("SELECT id, project, superseded_by FROM facts WHERE id = ?").get(supersedesId);
    if (!target) throw new Error(`no fact ${supersedesId}`);
    if (target.superseded_by) throw new Error(`fact ${supersedesId} is already superseded by fact ${target.superseded_by}`);
    supersededProject = target.project;
  }

  const [maskedFact] = maskSecrets([text]);
  return transaction(log, () => {
    const { id } = log.prepare("INSERT INTO facts (project, fact) VALUES (?, ?) RETURNING id").get(project, maskedFact);
    const insertSource = log.prepare("INSERT INTO fact_sources (fact_id, event_id) VALUES (?, ?)");
    for (const eventId of uniqueSources) insertSource.run(id, eventId);

    if (supersedesId !== null && supersedesId !== undefined) {
      log.prepare("UPDATE facts SET superseded_by = ? WHERE id = ?").run(id, supersedesId);
    }

    log.prepare(`
      INSERT OR IGNORE INTO accesses (fact_id, session_id, at)
      SELECT ?, session_id, MAX(at)
      FROM event_reads
      WHERE event_id IN (SELECT value FROM json_each(?))
      GROUP BY session_id
    `).run(id, JSON.stringify(uniqueSources));

    if (sessionId) {
      log.prepare(`
        INSERT INTO accesses (fact_id, session_id, at) VALUES (?, ?, ?)
        ON CONFLICT (fact_id, session_id) DO UPDATE SET at = excluded.at
      `).run(id, sessionId, at);
    }

    return { id: Number(id), project, fact: maskedFact, sources: uniqueSources, supersededProject };
  });
}
