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

test("a query finds events by their words", () => {
  const log = logSaying("the tunnel listens on 8443", "moles dig tunnels");

  const { rows } = runQuery(log, "SELECT e.content FROM events e JOIN events_fts ON events_fts.rowid = e.id WHERE events_fts MATCH 'listens'");

  assert.deepEqual(rows.map((row) => row.content), ["the tunnel listens on 8443"]);
});

test("a fact written by a query cites its events and is found by its words", () => {
  const log = logSaying("the tunnel listens on 8443");

  const id = note(log, "the tunnel port is 8443", 1);

  assert.deepEqual({ ...factOf(log, id), written_at: undefined }, { id, project: "/dev/app", fact: "the tunnel port is 8443", written_at: undefined, superseded_by: null, sources: [1] });
  assert.deepEqual(runQuery(log, "SELECT rowid FROM facts_fts WHERE facts_fts MATCH 'port'").rows.map((row) => row.rowid), [id]);
});

test("a fact changed or deleted by a query is found by what it says now", () => {
  const log = logSaying("the tunnel listens on 8443");
  const id = note(log, "the tunnel port is 8080", 1);

  assert.deepEqual(runQuery(log, `UPDATE facts SET fact = 'the tunnel port is 8443' WHERE id = ${id}`), { changes: 1, wrote: true });
  assert.equal(runQuery(log, "SELECT rowid FROM facts_fts WHERE facts_fts MATCH '8080'").rows.length, 0);
  assert.equal(runQuery(log, "SELECT rowid FROM facts_fts WHERE facts_fts MATCH '8443'").rows.length, 1);

  runQuery(log, `DELETE FROM facts WHERE id = ${id}`);
  assert.equal(factOf(log, id), null);
  assert.deepEqual(runQuery(log, "SELECT * FROM fact_sources").rows, []);
  assert.equal(runQuery(log, "SELECT rowid FROM facts_fts WHERE facts_fts MATCH '8443'").rows.length, 0);
});

test("a query may not change the sessions' record or the log's shape", () => {
  const log = logSaying("the tunnel listens on 8443");

  for (const sql of ["UPDATE events SET content = 'nothing'", "DELETE FROM sessions", "DROP TABLE facts", "CREATE TABLE notes (x)", "PRAGMA foreign_keys = OFF", "INSERT INTO accesses VALUES (1, 'me', '2099-01-01')"]) {
    assert.throws(() => runQuery(log, sql), /not authorized/, sql);
  }
  assert.ok(runQuery(log, "PRAGMA table_info(facts)").rows.some((column) => column.name === "fact"));
  assert.equal(runQuery(log, "SELECT content FROM events").rows[0].content, "the tunnel listens on 8443");
});

test("a fact can't cite an event the log doesn't hold", () => {
  const log = logSaying("the tunnel listens on 8443");

  assert.throws(() => note(log, "the tunnel port is 8443", 9999), /FOREIGN KEY/);
});

test("a secret written into a fact is masked before it is stored", () => {
  const log = logSaying("the tunnel listens on 8443");
  const token = fakeToken();

  const id = note(log, `deploy with GITHUB_TOKEN=${token}`, 1);

  assert.equal(factOf(log, id).fact, "deploy with GITHUB_TOKEN=[masked: github-pat]");
});

test("a fact superseded by a query names the fact that replaced it, and the change waits for the cache", () => {
  const log = logSaying("the tunnel listens on 8443");
  const old = note(log, "the tunnel port is 8080", 1);
  const replacement = note(log, "the tunnel port is 8443", 1);

  runQuery(log, `UPDATE facts SET superseded_by = ${replacement} WHERE id = ${old}`);

  assert.equal(factOf(log, old).superseded_by, replacement);
  assert.deepEqual(log.prepare("SELECT fact_id, project FROM fact_changes").all().map((row) => ({ ...row })), [{ fact_id: old, project: "/dev/app" }]);
});

test("deleting a fact takes the record of its look-ups with it", () => {
  const log = logSaying("the tunnel listens on 8443");
  const id = note(log, "the tunnel port is 8443", 1);
  log.prepare("INSERT INTO accesses VALUES (?, 'reader', '2026-12-03')").run(id);

  runQuery(log, `DELETE FROM facts WHERE id = ${id}`);

  assert.deepEqual(log.prepare("SELECT * FROM accesses").all(), []);
});
