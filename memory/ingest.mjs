import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { transaction } from "./log.mjs";
import { maskSecrets } from "./mask.mjs";
import { projectOf } from "./project.mjs";

export function ingest(log, harness, { sessionId, transcript, cwd }) {
  const logged = (file) => watermark(log, file) > 0;
  for (const source of harness.sources(transcript, sessionId, logged)) {
    ingestSource(log, harness, { ...source, cwd });
  }
}

/** Attribute a session to its starting project even if the agent later changes directories. */
export function startSession(log, harness, { sessionId, cwd, parentSessionId }) {
  if (log.prepare("SELECT 1 FROM sessions WHERE id = ?").get(sessionId)) return;
  log.prepare("INSERT OR IGNORE INTO sessions (id, harness, project, cwd, parent_session_id) VALUES (?, ?, ?, ?, ?)")
    .run(sessionId, harness.name, projectOf(cwd), cwd, parentSessionId ?? null);
}

function ingestSource(log, harness, source) {
  const from = watermark(log, source.file);
  const { records, end } = recordsSince(source.file, from);
  const rawTitle = harness.title?.(records, source) ?? null;
  if (end === from && !rawTitle) return;

  const events = end > from ? masked(eventsIn(log, harness, source.sessionId, records)) : [];
  const title = rawTitle ? maskSecrets([rawTitle])[0] : null;
  startSession(log, harness, source);

  transaction(log, () => {
    if (title) log.prepare("UPDATE sessions SET title = ? WHERE id = ?").run(title, source.sessionId);
    if (end === from) return;
    // Re-check watermark inside the transaction in case a concurrent ingest finished while masking ran.
    if (watermark(log, source.file) !== from) return;
    appendEvents(log, source.sessionId, events);
    setWatermark(log, source.file, end);
  });
}

/** Match tool results to their originating tool_call when the harness omits the tool name on results. */
function eventsIn(log, harness, sessionId, records) {
  const calledEarlier = toolLookup(log, sessionId);
  const called = new Map();

  return records.flatMap((record) => harness.events(record)).map((event) => {
    if (event.kind === "tool_call") called.set(event.callId, event.tool);
    if (event.kind !== "tool_result" || event.tool) return event;
    return { ...event, tool: called.get(event.callId) ?? calledEarlier(event.callId) };
  });
}

function masked(events) {
  const contents = maskSecrets(events.map((event) => event.content));
  return events.map((event, index) => ({ ...event, content: contents[index] }));
}

function appendEvents(log, sessionId, events) {
  if (events.length === 0) return;
  const append = log.prepare("INSERT INTO events (session_id, seq, at, kind, tool, call_id, content) VALUES (?, ?, ?, ?, ?, ?, ?)");
  let seq = nextSeq(log, sessionId);
  for (const event of events) {
    append.run(sessionId, seq++, event.at, event.kind, event.tool ?? null, event.callId ?? null, event.content);
  }
  log.prepare("UPDATE sessions SET started_at = COALESCE(started_at, ?), ended_at = ? WHERE id = ?")
    .run(events[0].at, events.at(-1).at, sessionId);
}

/** Stop at the last newline so a partial line from an active writer waits until the next ingest. */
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

function nextSeq(log, sessionId) {
  return log.prepare("SELECT COALESCE(MAX(seq), -1) + 1 AS next FROM events WHERE session_id = ?").get(sessionId).next;
}

function toolLookup(log, sessionId) {
  const find = log.prepare("SELECT tool FROM events WHERE session_id = ? AND call_id = ? AND kind = 'tool_call'");
  return (callId) => find.get(sessionId, callId)?.tool ?? null;
}
