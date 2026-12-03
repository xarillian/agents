/** The events that best match a full-text query, best first. */
export function search(log, { query, project, kind, since, limit }) {
  const filters = ["events_fts MATCH ?"];
  const values = [query];
  if (project) filters.push("s.project = ?"), values.push(project);
  if (kind) filters.push("e.kind = ?"), values.push(kind);
  if (since) filters.push("e.at >= ?"), values.push(since);

  return log.prepare(`
    SELECT e.id, e.at, e.kind, e.tool, s.harness, s.project,
           snippet(events_fts, 0, '[', ']', ' … ', 32) AS snippet
    FROM events_fts
    JOIN events e ON e.id = events_fts.rowid
    JOIN sessions s ON s.id = e.session_id
    WHERE ${filters.join(" AND ")}
    ORDER BY rank
    LIMIT ?`).all(...values, limit);
}

/** An event with up to `around` of its session's events on each side, in order. */
export function eventWindow(log, id, around) {
  const focus = log.prepare("SELECT session_id, seq FROM events WHERE id = ?").get(id);
  if (!focus) return [];
  return log.prepare(`
    SELECT e.id, e.seq, e.at, e.kind, e.tool, e.content, s.harness, s.project
    FROM events e JOIN sessions s ON s.id = e.session_id
    WHERE e.session_id = ? AND e.seq BETWEEN ? AND ?
    ORDER BY e.seq`).all(focus.session_id, focus.seq - around, focus.seq + around);
}

export function recordRead(log, eventId, sessionId, at) {
  log.prepare("INSERT OR IGNORE INTO reads (event_id, session_id, at) VALUES (?, ?, ?)").run(eventId, sessionId, at);
}

/** How many separate sessions have opened any of these events. */
export function readerCount(log, eventIds) {
  return log.prepare("SELECT COUNT(DISTINCT session_id) AS readers FROM reads WHERE event_id IN (SELECT value FROM json_each(?))")
    .get(JSON.stringify(eventIds)).readers;
}

export function missingEvents(log, eventIds) {
  const known = log.prepare("SELECT 1 FROM events WHERE id = ?");
  return eventIds.filter((id) => !known.get(id));
}

export function describe(log) {
  return {
    tables: log.prepare("SELECT sql FROM sqlite_master WHERE name IN ('sessions', 'events', 'reads') ORDER BY name").all().map((row) => row.sql),
    kinds: log.prepare("SELECT kind, COUNT(*) AS events FROM events GROUP BY kind ORDER BY events DESC").all(),
    projects: log.prepare(`
      SELECT project, harness, COUNT(*) AS sessions, MIN(started_at) AS first, MAX(ended_at) AS last
      FROM sessions GROUP BY project, harness ORDER BY last DESC`).all(),
  };
}
