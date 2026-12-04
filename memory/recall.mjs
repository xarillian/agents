import { EVERYWHERE, sourcesOf } from "./log.mjs";

const SNIPPET_TOKENS = 16;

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

export function eventWindow(log, id, around) {
  const focus = log.prepare("SELECT session_id, seq FROM events WHERE id = ?").get(id);
  if (!focus) return [];
  return log.prepare(`
    SELECT e.id, e.session_id, e.seq, e.at, e.kind, e.tool, e.content, s.harness, s.project
    FROM events e JOIN sessions s ON s.id = e.session_id
    WHERE e.session_id = ? AND e.seq BETWEEN ? AND ?
    ORDER BY e.seq`).all(focus.session_id, focus.seq - around, focus.seq + around);
}

export function factsCiting(log, eventIds) {
  return log.prepare("SELECT DISTINCT fact_id FROM fact_sources WHERE event_id IN (SELECT value FROM json_each(?))")
    .all(JSON.stringify(eventIds)).map(({ fact_id }) => fact_id);
}

export function activeFactsCiting(log, eventId) {
  return log.prepare(`
    SELECT fs.fact_id
    FROM fact_sources fs
    JOIN facts f ON f.id = fs.fact_id
    WHERE fs.event_id = ? AND f.superseded_by IS NULL
    ORDER BY fs.fact_id
  `).all(eventId).map(({ fact_id }) => fact_id);
}

export function supersedes(log, factId) {
  return log.prepare("SELECT id FROM facts WHERE superseded_by = ? ORDER BY id").all(factId).map(({ id }) => id);
}

export function listSessions(log, { project, since, limit }) {
  return log.prepare(`
    SELECT s.id, s.harness, s.project, s.title, s.parent_session_id, s.started_at, s.ended_at, COUNT(e.id) AS events,
           (SELECT content FROM events WHERE session_id = s.id AND kind = 'user' ORDER BY seq LIMIT 1) AS first_prompt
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
      WHERE type = 'table' AND name IN ('sessions', 'events', 'event_reads', 'facts', 'fact_sources', 'accesses')
      ORDER BY name`).all().map((row) => row.sql),
    kinds: log.prepare("SELECT kind, COUNT(*) AS events FROM events GROUP BY kind ORDER BY events DESC").all(),
    projects: log.prepare(`
      SELECT s.project, s.harness, COUNT(DISTINCT s.id) AS sessions, MIN(e.at) AS first, MAX(e.at) AS last
      FROM sessions s JOIN events e ON e.session_id = s.id
      GROUP BY s.project, s.harness ORDER BY last DESC`).all(),
    facts: log.prepare("SELECT project, COUNT(*) AS facts, SUM(superseded_by IS NOT NULL) AS superseded FROM facts GROUP BY project").all(),
  };
}

/** Record at most one access per (fact, session) so repeated reads in one session don't inflate rank. */
export function recordAccess(log, factIds, sessionId, at) {
  const record = log.prepare(`
    INSERT INTO accesses (fact_id, session_id, at) VALUES (?, ?, ?)
    ON CONFLICT (fact_id, session_id) DO UPDATE SET at = excluded.at`);
  for (const id of new Set(factIds)) record.run(id, sessionId, at);
}

export function recordEventRead(log, eventId, sessionId, at) {
  log.prepare(`
    INSERT INTO event_reads (event_id, session_id, at) VALUES (?, ?, ?)
    ON CONFLICT (event_id, session_id) DO UPDATE SET at = excluded.at`).run(eventId, sessionId, at);
}

export function eventReadSessions(log, eventId, since) {
  return log.prepare("SELECT COUNT(*) AS sessions FROM event_reads WHERE event_id = ? AND at >= ?")
    .get(eventId, since).sessions;
}

export function hotUncitedEvents(log, { project, since, minSessions, limit }) {
  return log.prepare(`
    SELECT e.id, e.session_id, e.seq, e.at, e.kind, e.tool, e.content, s.project, COUNT(er.session_id) AS sessions
    FROM events e
    JOIN sessions s ON s.id = e.session_id
    JOIN event_reads er ON er.event_id = e.id
    WHERE (? IS NULL OR s.project = ?)
      AND er.at >= ?
      AND NOT EXISTS (
        SELECT 1 FROM fact_sources fs
        JOIN facts f ON f.id = fs.fact_id
        WHERE fs.event_id = e.id AND f.superseded_by IS NULL
      )
    GROUP BY e.id
    HAVING sessions >= ?
    ORDER BY sessions DESC, MAX(er.at) DESC
    LIMIT ?`).all(project, project, since, minSessions, limit);
}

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
