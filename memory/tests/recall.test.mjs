import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { claude } from "../harnesses/claude.mjs";
import { ingest } from "../ingest.mjs";
import { projectOf } from "../project.mjs";
import { eventWindow, missingEvents, readerCount, recordRead, search } from "../recall.mjs";
import { emptyLog, git, jsonl, scratch } from "./support.mjs";

const at = "2026-12-03T10:00:00.000Z";
const said = (role, text) => ({ type: role, timestamp: at, message: { role, content: text } });

function sessionIn(log, sessionId, cwd, ...records) {
  ingest(log, claude, { sessionId, transcript: jsonl(join(scratch(), `${sessionId}.jsonl`), records), cwd });
}

test("a search stays inside its project until it is widened", () => {
  const log = emptyLog();
  const [here, elsewhere] = [scratch(), scratch()];
  sessionIn(log, "s1", here, said("user", "the tunnel listens on 8443"));
  sessionIn(log, "s2", elsewhere, said("user", "tunnels are dug by moles"));

  const scoped = search(log, { query: "tunnel", project: here, limit: 10 });
  const everywhere = search(log, { query: "tunnel", project: null, limit: 10 });

  assert.deepEqual(scoped.map((match) => match.project), [here]);
  assert.equal(scoped[0].snippet, "the [tunnel] listens on 8443");
  assert.equal(everywhere.length, 2);
});

test("a search can be narrowed to one kind of event and to recent ones", () => {
  const log = emptyLog();
  const cwd = scratch();
  sessionIn(log, "s1", cwd, said("user", "where is the tunnel?"), said("assistant", "The tunnel is in the justfile."));

  assert.deepEqual(search(log, { query: "tunnel", project: cwd, kind: "assistant", limit: 10 }).map((match) => match.kind), ["assistant"]);
  assert.deepEqual(search(log, { query: "tunnel", project: cwd, since: "2027-01-01", limit: 10 }), []);
});

test("reading an event with its neighbours returns that stretch of the session in order", () => {
  const log = emptyLog();
  sessionIn(log, "s1", scratch(), said("user", "one"), said("assistant", "two"), said("user", "three"), said("assistant", "four"));
  const three = search(log, { query: "three", project: null, limit: 1 })[0].id;

  assert.deepEqual(eventWindow(log, three, 1).map((event) => event.content), ["two", "three", "four"]);
  assert.deepEqual(eventWindow(log, three, 0).map((event) => event.content), ["three"]);
  assert.deepEqual(eventWindow(log, 9999, 1), []);
});

test("an event opened twice by one session and once by another has two readers", () => {
  const log = emptyLog();
  sessionIn(log, "s1", scratch(), said("user", "the tunnel listens on 8443"));
  const [{ id }] = search(log, { query: "tunnel", project: null, limit: 1 });

  recordRead(log, id, "reader-a", at);
  recordRead(log, id, "reader-a", at);
  recordRead(log, id, "reader-b", at);

  assert.equal(readerCount(log, [id]), 2);
  assert.deepEqual(missingEvents(log, [id, 9999]), [9999]);
});

test("every worktree of a repository belongs to the project of its main checkout", () => {
  const repo = join(scratch(), "repo");
  mkdirSync(repo);
  git(repo, "init", "--quiet");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "--quiet", "--allow-empty", "-m", "start");
  const worktree = join(scratch(), "feature");
  git(repo, "worktree", "add", "--quiet", worktree);
  mkdirSync(join(worktree, "nested"));
  const outside = scratch();

  assert.equal(projectOf(join(worktree, "nested")), projectOf(repo));
  assert.match(projectOf(repo), /\/repo$/);
  assert.equal(projectOf(outside), outside);
});
