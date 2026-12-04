import { EVERYWHERE, sourcesOf } from "./log.mjs";

const SNIPPET_TOKENS = 16;

/**
 * The facts and events that best match a full-text query, best first: a few words round each
 * match, and where to read on. Facts are searched in the project and everywhere; events in the project.
 */
export function search(log, { query, project, limit }) {
  const facts = log.prepare(`
    SELECT f.id, f.project, f.superseded_by, snippet(facts_fts, 0, '[', ']', ' … ', ${SNIPPET_TOKENS}) AS snippet
    FROM facts_fts JOIN facts f ON f.id = facts_fts.rowid
    WHERE facts_fts MATCH ? AND (? IS NULL OR f.project IN (?, '${EVERYWHERE}'))
    ORDER BY rank LIMIT ?`).all(query, project, project, limit);
  const events = log.prepare(`
    SELECT e.id, e.session_id, e.seq, e.at, e.kind, e.tool, s.project,
           snippet(events_fts, 0, '[', ']', ' … ', ${SNIPPET_TOKENS}) AS snippet
    FROM events_fts
    JOIN events e ON e.id = events_fts.rowid
    JOIN sessions s ON s.id = e.session_id
    WHERE events_fts MATCH ? AND (? IS NULL OR s.project = ?)
    ORDER BY rank LIMIT ?`).all(query, project, project, limit);
  return { facts, events };
}

/** An event with up to `around` of its session's events on each side, in order. */
export function eventWindow(log, id, around) {
  const focus = log.prepare("SELECT session_id, seq FROM events WHERE id = ?").get(id);
  if (!focus) return [];
  return log.prepare(`
    SELECT e.id, e.session_id, e.seq, e.at, e.kind, e.tool, e.content, s.harness, s.project
    FROM events e JOIN sessions s ON s.id = e.session_id
    WHERE e.session_id = ? AND e.seq BETWEEN ? AND ?
    ORDER BY e.seq`).all(focus.session_id, focus.seq - around, focus.seq + around);
}

/** The facts that cite any of these events. */
export function factsCiting(log, eventIds) {
  return log.prepare("SELECT DISTINCT fact_id FROM fact_sources WHERE event_id IN (SELECT value FROM json_each(?))")
    .all(JSON.stringify(eventIds)).map(({ fact_id }) => fact_id);
}

/** The facts this one replaced. */
export function supersedes(log, factId) {
  return log.prepare("SELECT id FROM facts WHERE superseded_by = ? ORDER BY id").all(factId).map(({ id }) => id);
}

/** Recent sessions, newest first, with how many events each holds. */
export function listSessions(log, { project, since, limit }) {
  return log.prepare(`
    SELECT s.id, s.harness, s.project, s.parent_session_id, s.started_at, s.ended_at, COUNT(e.id) AS events
    FROM sessions s LEFT JOIN events e ON e.session_id = s.id
    WHERE (? IS NULL OR s.project = ?) AND (? IS NULL OR s.started_at >= ?)
    GROUP BY s.id
    ORDER BY COALESCE(s.started_at, MIN(e.at)) DESC
    LIMIT ?`).all(project, project, since ?? null, since ?? null, limit);
}

export function describe(log) {
  return {
    tables: log.prepare(`
      SELECT sql FROM sqlite_master
      WHERE type = 'table' AND name IN ('sessions', 'events', 'facts', 'fact_sources', 'accesses')
      ORDER BY name`).all().map((row) => row.sql),
    kinds: log.prepare("SELECT kind, COUNT(*) AS events FROM events GROUP BY kind ORDER BY events DESC").all(),
    projects: log.prepare(`
      SELECT s.project, s.harness, COUNT(DISTINCT s.id) AS sessions, MIN(e.at) AS first, MAX(e.at) AS last
      FROM sessions s JOIN events e ON e.session_id = s.id
      GROUP BY s.project, s.harness ORDER BY last DESC`).all(),
    facts: log.prepare("SELECT project, COUNT(*) AS facts, SUM(superseded_by IS NOT NULL) AS superseded FROM facts GROUP BY project").all(),
  };
}

/** Notes that a session looked these facts up; a session counts once per fact however often it looks. */
export function recordAccess(log, factIds, sessionId, at) {
  const record = log.prepare(`
    INSERT INTO accesses (fact_id, session_id, at) VALUES (?, ?, ?)
    ON CONFLICT (fact_id, session_id) DO UPDATE SET at = excluded.at`);
  for (const id of new Set(factIds)) record.run(id, sessionId, at);
}

/** The standing facts of a scope that the most sessions looked up since `since`, then the most recently looked up. */
export function hotFacts(log, { scope, since, limit, excluding }) {
  return log.prepare(`
    SELECT f.id, f.fact, COUNT(a.session_id) AS sessions
    FROM facts f JOIN accesses a ON a.fact_id = f.id
    WHERE f.project = ? AND f.superseded_by IS NULL AND a.at >= ?
      AND f.id NOT IN (SELECT value FROM json_each(?))
    GROUP BY f.id
    ORDER BY sessions DESC, MAX(a.at) DESC
    LIMIT ?`).all(scope, since, JSON.stringify(excluding), limit)
    .map((fact) => ({ ...fact, sources: sourcesOf(log, fact.id) }));
}
