import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { claude } from "../harnesses/claude.mjs";
import { ingest } from "../ingest.mjs";
import { factOf } from "../log.mjs";
import { runQuery } from "../query.mjs";
import { claudeSaid, emptyLog, fakeToken, jsonl, scratch } from "./support.mjs";

function logSaying(...lines) {
  const log = emptyLog();
  const records = lines.map((line) => claudeSaid("user", line));
  ingest(log, claude, { sessionId: "s1", transcript: jsonl(join(scratch(), "s1.jsonl"), records), cwd: scratch() });
  return log;
}

function note(log, fact, ...sources) {
  const [{ id }] = runQuery(log, `INSERT INTO facts (project, fact) VALUES ('/dev/app', '${fact}') RETURNING id`).rows;
  for (const source of sources) runQuery(log, `INSERT INTO fact_sources (fact_id, event_id) VALUES (${id}, ${source})`);
  return id;
}

test("queries events with FTS5", () => {
  const log = logSaying("the tunnel listens on 8443", "moles dig tunnels");

  const { rows } = runQuery(log, "SELECT e.content FROM events e JOIN events_fts ON events_fts.rowid = e.id WHERE events_fts MATCH 'listens'");

  assert.deepEqual(rows.map((row) => row.content), ["the tunnel listens on 8443"]);
});

test("inserts facts with event citations and indexes them in FTS5", () => {
  const log = logSaying("the tunnel listens on 8443");

  const id = note(log, "the tunnel port is 8443", 1);

  assert.deepEqual({ ...factOf(log, id), written_at: undefined }, { id, project: "/dev/app", fact: "the tunnel port is 8443", written_at: undefined, superseded_by: null, sources: [1] });
  assert.deepEqual(runQuery(log, "SELECT rowid FROM facts_fts WHERE facts_fts MATCH 'port'").rows.map((row) => row.rowid), [id]);
});

test("keeps facts append-only by blocking fact edits, deletes, and direct FTS or access tampering", () => {
  const log = logSaying("the tunnel listens on 8443");
  const id = note(log, "the tunnel port is 8080", 1);
  log.prepare("INSERT INTO accesses VALUES (?, 'reader', '2026-12-03')").run(id);
  log.prepare("INSERT INTO event_reads VALUES (1, 'reader', '2026-12-03')").run();

  for (const sql of [
    `UPDATE facts SET fact = 'the tunnel port is 8443' WHERE id = ${id}`,
    `UPDATE facts SET project = '/other' WHERE id = ${id}`,
    `DELETE FROM facts WHERE id = ${id}`,
    `DELETE FROM fact_sources WHERE fact_id = ${id}`,
    "DELETE FROM accesses",
    "DELETE FROM event_reads",
    "DELETE FROM facts_fts_data",
    "INSERT INTO facts_fts (rowid, fact) VALUES (999, 'spoofed')",
    "UPDATE events SET content = 'nothing'",
    "DELETE FROM sessions",
    "DROP TABLE facts",
    "CREATE TABLE notes (x)",
    "PRAGMA foreign_keys = OFF",
    "INSERT INTO accesses VALUES (1, 'me', '2099-01-01')",
  ]) {
    assert.throws(() => runQuery(log, sql), /not authorized|may not be modified/, sql);
  }
  assert.ok(runQuery(log, "PRAGMA table_info(facts)").rows.some((column) => column.name === "fact"));
  assert.equal(factOf(log, id).fact, "the tunnel port is 8080");
  assert.equal(runQuery(log, "SELECT content FROM events").rows[0].content, "the tunnel listens on 8443");
});

test("rejects fact citations pointing to nonexistent events", () => {
  const log = logSaying("the tunnel listens on 8443");

  assert.throws(() => note(log, "the tunnel port is 8443", 9999), /FOREIGN KEY/);
});

test("masks secrets in write queries before inserting facts", () => {
  const log = logSaying("the tunnel listens on 8443");
  const token = fakeToken();

  const id = note(log, `deploy with GITHUB_TOKEN=${token}`, 1);

  assert.equal(factOf(log, id).fact, "deploy with GITHUB_TOKEN=[masked: github-pat]");
});

test("records fact_changes when a query marks a fact as superseded", () => {
  const log = logSaying("the tunnel listens on 8443");
  const old = note(log, "the tunnel port is 8080", 1);
  const replacement = note(log, "the tunnel port is 8443", 1);

  runQuery(log, `UPDATE facts SET superseded_by = ${replacement} WHERE id = ${old}`);

  assert.equal(factOf(log, old).superseded_by, replacement);
  assert.deepEqual(log.prepare("SELECT fact_id, project FROM fact_changes").all().map((row) => ({ ...row })), [{ fact_id: old, project: "/dev/app" }]);
});
