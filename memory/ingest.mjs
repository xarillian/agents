import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { transaction } from "./log.mjs";
import { maskSecrets } from "./mask.mjs";
import { projectOf } from "./project.mjs";

/** Appends whatever a session's transcript has gained since it was last ingested. */
export function ingest(log, harness, { sessionId, transcript, cwd }) {
  for (const source of harness.sources(transcript, sessionId)) {
    ingestSource(log, harness, source, cwd);
  }
}

function ingestSource(log, harness, source, cwd) {
  const from = watermark(log, source.file);
  const { records, end } = recordsSince(source.file, from);
  if (end === from) return;
  const events = masked(eventsIn(log, harness, source.sessionId, records));

  transaction(log, () => {
    // Masking takes long enough for another ingest of this transcript to have logged the same stretch.
    if (watermark(log, source.file) !== from) return;
    startSession(log, harness, source, cwd);
    let seq = nextSeq(log, source.sessionId);
    for (const event of events) appendEvent(log, source.sessionId, seq++, event);
    stampSession(log, source.sessionId);
    setWatermark(log, source.file, end);
  });
}

/** A tool's result names its tool by the call that asked for it, which may be in this stretch or an earlier one. */
function eventsIn(log, harness, sessionId, records) {
  const calledEarlier = toolLookup(log, sessionId);
  const called = new Map();
  const toolOf = (callId) => called.get(callId) ?? calledEarlier(callId);

  return records.flatMap((record) => {
    const events = harness.events(record, { toolOf });
    for (const event of events) if (event.kind === "tool_call") called.set(event.callId, event.tool);
    return events;
  });
}

function masked(events) {
  const contents = maskSecrets(events.map((event) => event.content));
  return events.map((event, index) => ({ ...event, content: contents[index] }));
}

/** A harness may be mid-write, so a trailing partial line waits for the next ingest. */
function recordsSince(file, from) {
  const text = readFrom(file, from);
  const complete = text.subarray(0, text.lastIndexOf(0x0a) + 1);
  return { records: complete.toString("utf8").split("\n").flatMap(parsed), end: from + complete.length };
}

function readFrom(file, from) {
  let descriptor;
  try {
    descriptor = openSync(file, "r");
  } catch (error) {
    if (error.code === "ENOENT") return Buffer.alloc(0);
    throw error;
  }
  try {
    const length = Math.max(0, fstatSync(descriptor).size - from);
    const buffer = Buffer.alloc(length);
    readSync(descriptor, buffer, 0, length, from);
    return buffer;
  } finally {
    closeSync(descriptor);
  }
}

function parsed(line) {
  try {
    const record = JSON.parse(line);
    return record && typeof record === "object" ? [record] : [];
  } catch {
    return [];
  }
}

function watermark(log, file) {
  return log.prepare("SELECT offset FROM watermarks WHERE source = ?").get(file)?.offset ?? 0;
}

function setWatermark(log, file, offset) {
  log.prepare("INSERT INTO watermarks (source, offset) VALUES (?, ?) ON CONFLICT (source) DO UPDATE SET offset = excluded.offset")
    .run(file, offset);
}

function startSession(log, harness, source, cwd) {
  log.prepare("INSERT OR IGNORE INTO sessions (id, harness, project, cwd, parent_session_id) VALUES (?, ?, ?, ?, ?)")
    .run(source.sessionId, harness.name, projectOf(cwd), cwd, source.parentSessionId ?? null);
}

function stampSession(log, sessionId) {
  log.prepare(`
    UPDATE sessions SET
      started_at = (SELECT MIN(at) FROM events WHERE session_id = sessions.id),
      ended_at = (SELECT MAX(at) FROM events WHERE session_id = sessions.id)
    WHERE id = ?`).run(sessionId);
}

function nextSeq(log, sessionId) {
  return log.prepare("SELECT COALESCE(MAX(seq), -1) + 1 AS next FROM events WHERE session_id = ?").get(sessionId).next;
}

function toolLookup(log, sessionId) {
  const find = log.prepare("SELECT tool FROM events WHERE session_id = ? AND call_id = ? AND kind = 'tool_call'");
  return (callId) => find.get(sessionId, callId)?.tool ?? null;
}

function appendEvent(log, sessionId, seq, event) {
  log.prepare("INSERT INTO events (session_id, seq, at, kind, tool, call_id, content) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(sessionId, seq, event.at, event.kind, event.tool ?? null, event.callId ?? null, event.content);
}
