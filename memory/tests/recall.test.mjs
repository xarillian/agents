import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { claude } from "../harnesses/claude.mjs";
import { ingest } from "../ingest.mjs";
import { EVERYWHERE } from "../log.mjs";
import {
  activeFactsCiting,
  eventReadSessions,
  eventWindow,
  factsCiting,
  hotFacts,
  hotUncitedEvents,
  listSessions,
  recordAccess,
  recordEventRead,
  search,
} from "../recall.mjs";
import { claudeSaid as said, emptyLog, jsonl, scratch } from "./support.mjs";

function sessionIn(log, sessionId, cwd, ...records) {
  ingest(log, claude, { sessionId, transcript: jsonl(join(scratch(), `${sessionId}.jsonl`), records), cwd });
}

function fact(log, project, text, ...sources) {
  const { lastInsertRowid } = log.prepare("INSERT INTO facts (project, fact) VALUES (?, ?)").run(project, text);
  for (const source of sources) log.prepare("INSERT INTO fact_sources VALUES (?, ?)").run(lastInsertRowid, source);
  return Number(lastInsertRowid);
}

test("scopes search to current project and everywhere facts unless widened", () => {
  const log = emptyLog();
  const [here, elsewhere] = [scratch(), scratch()];
  sessionIn(log, "s1", here, said("user", "the tunnel listens on 8443"));
  sessionIn(log, "s2", elsewhere, said("user", "tunnels are dug by moles"));
  fact(log, here, "the tunnel port is 8443", 1);
  fact(log, EVERYWHERE, "every tunnel needs a key");
  fact(log, elsewhere, "the moles' tunnel is under the shed", 2);

  const scoped = search(log, { query: "tunnel*", project: here, limit: 10 });
  const everywhere = search(log, { query: "tunnel*", project: null, limit: 10 });

  assert.deepEqual(scoped.facts.map((match) => match.project).sort(), [EVERYWHERE, here].sort());
  assert.deepEqual(scoped.events.map((match) => match.snippet), ["the [tunnel] listens on 8443"]);
  assert.equal(scoped.events[0].seq, 0);
  assert.equal(everywhere.facts.length, 3);
  assert.equal(everywhere.events.length, 2);
});

test("returns the target event and surrounding events in sequence order", () => {
  const log = emptyLog();
  sessionIn(log, "s1", scratch(), said("user", "one"), said("assistant", "two"), said("user", "three"), said("assistant", "four"));

  assert.deepEqual(eventWindow(log, 3, 1).map((event) => event.content), ["two", "three", "four"]);
  assert.deepEqual(eventWindow(log, 3, 0).map((event) => event.content), ["three"]);
  assert.deepEqual(eventWindow(log, 9999, 1), []);
});

test("returns fact IDs citing any of the given events", () => {
  const log = emptyLog();
  sessionIn(log, "s1", scratch(), said("user", "the tunnel listens on 8443"), said("user", "moles"));
  const port = fact(log, "/dev/app", "the tunnel port is 8443", 1);
  fact(log, "/dev/app", "moles dig", 2);

  assert.deepEqual(factsCiting(log, [1]), [port]);
});

test("ranks hot facts by distinct accessing sessions while excluding pinned and superseded facts", () => {
  const log = emptyLog();
  sessionIn(log, "s1", scratch(), said("user", "notes"));
  const [port, key, moles, stale, pinned] = ["port", "key", "moles", "stale", "pinned"].map((text) => fact(log, "/dev/app", text, 1));
  log.prepare("UPDATE facts SET superseded_by = ? WHERE id = ?").run(port, stale);
  for (const reader of ["a", "b", "c"]) recordAccess(log, [port, stale, pinned], reader, "2026-12-03T00:00:00Z");
  recordAccess(log, [key, key], "a", "2026-12-03T00:00:00Z");
  recordAccess(log, [key], "b", "2026-12-03T00:00:00Z");
  recordAccess(log, [moles], "a", "2026-10-01T00:00:00Z");

  const hot = hotFacts(log, { scope: "/dev/app", since: "2026-11-03T00:00:00Z", limit: 5, excluding: [pinned] });

  assert.deepEqual(hot.map(({ id, sessions }) => [id, sessions]), [[port, 3], [key, 2]]);
  assert.deepEqual(hot[0].sources, [1]);
});

test("lists project sessions newest first with event counts, titles, and first prompts", () => {
  const log = emptyLog();
  const here = scratch();
  sessionIn(log, "old", here, { ...said("user", "one"), timestamp: "2026-12-01T00:00:00Z" });
  sessionIn(
    log,
    "new",
    here,
    { type: "custom-title", customTitle: "Tunnel fix" },
    { ...said("user", "first prompt"), timestamp: "2026-12-03T00:00:00Z" },
    { ...said("user", "second prompt"), timestamp: "2026-12-03T00:01:00Z" },
  );
  sessionIn(log, "elsewhere", scratch(), said("user", "three"));

  assert.deepEqual(
    listSessions(log, { project: here, limit: 10 }).map(({ id, events, title, first_prompt }) => [id, events, title, first_prompt]),
    [
      ["new", 2, "Tunnel fix", "first prompt"],
      ["old", 1, null, "one"],
    ],
  );
});

test("tracks event reads across sessions and surfaces uncited candidates until an active fact cites them", () => {
  const log = emptyLog();
  const here = scratch();
  sessionIn(log, "s1", here, said("user", "tunnel listens on 8443"), said("user", "other event"));

  recordEventRead(log, 1, "r1", "2026-12-03T00:00:00Z");
  recordEventRead(log, 1, "r1", "2026-12-03T01:00:00Z");
  recordEventRead(log, 1, "r2", "2026-12-03T02:00:00Z");
  recordEventRead(log, 2, "r1", "2026-12-03T02:00:00Z");

  assert.equal(eventReadSessions(log, 1, "2026-11-03T00:00:00Z"), 2);
  assert.deepEqual(
    hotUncitedEvents(log, { project: here, since: "2026-11-03T00:00:00Z", minSessions: 2, limit: 10 }).map(({ id, sessions }) => [id, sessions]),
    [[1, 2]],
  );

  const factId = fact(log, here, "tunnel uses 8443", 1);
  assert.deepEqual(activeFactsCiting(log, 1), [factId]);
  assert.deepEqual(hotUncitedEvents(log, { project: here, since: "2026-11-03T00:00:00Z", minSessions: 2, limit: 10 }), []);

  const replacement = fact(log, here, "tunnel uses 9443", 2);
  log.prepare("UPDATE facts SET superseded_by = ? WHERE id = ?").run(replacement, factId);
  assert.deepEqual(
    hotUncitedEvents(log, { project: here, since: "2026-11-03T00:00:00Z", minSessions: 2, limit: 10 }).map(({ id }) => id),
    [1],
  );
});
