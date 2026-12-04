import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { hotIn, pin, pinnedIn } from "../cache.mjs";
import { sessionContext } from "../context.mjs";
import { claude } from "../harnesses/claude.mjs";
import { ingest } from "../ingest.mjs";
import { EVERYWHERE, factOf, recordFact } from "../log.mjs";
import { runQuery } from "../query.mjs";
import { recordAccess, recordEventRead } from "../recall.mjs";
import { syncCache } from "../sync.mjs";
import { claudeSaid, emptyLog, fakeToken, jsonl, scratch, startRedis } from "./support.mjs";

const now = new Date("2026-12-03T10:00:00.000Z");
const recently = "2026-12-02T10:00:00.000Z";

function logWithFacts(...facts) {
  const log = emptyLog();
  ingest(log, claude, { sessionId: "s1", transcript: jsonl(join(scratch(), "s1.jsonl"), [claudeSaid("user", "notes")]), cwd: scratch() });
  const ids = facts.map(([project, text]) => {
    const [{ id }] = runQuery(log, `INSERT INTO facts (project, fact) VALUES ('${project}', '${text}') RETURNING id`).rows;
    runQuery(log, `INSERT INTO fact_sources VALUES (${id}, 1)`);
    return id;
  });
  return { log, ids };
}

test("removes superseded facts from Redis pins", async (t) => {
  const redis = await startRedis(t);
  const { log, ids: [old, replacement] } = logWithFacts(["/dev/app", "port 8080"], ["/dev/app", "port 8443"]);
  pin(redis, { ...factOf(log, old), now });

  runQuery(log, `UPDATE facts SET superseded_by = ${replacement} WHERE id = ${old}`);
  syncCache(log, redis, { scopes: [], now });

  assert.deepEqual(pinnedIn(redis, "/dev/app"), []);
});

test("distills an L2 event into an L0 fact with masked text, seeded reads, and supersession", async (t) => {
  const redis = await startRedis(t);
  const log = emptyLog();
  const project = scratch();
  ingest(log, claude, { sessionId: "s1", transcript: jsonl(join(scratch(), "s1.jsonl"), [claudeSaid("user", "port 8080")]), cwd: project });
  recordEventRead(log, 1, "r1", recently);
  recordEventRead(log, 1, "r2", recently);

  const token = fakeToken();
  const first = recordFact(log, {
    project,
    fact: `tunnel listens on 8080 (token ${token})`,
    sources: [1],
    sessionId: "r3",
    at: recently,
  });
  assert.equal(first.fact, "tunnel listens on 8080 (token [masked: github-pat])");
  assert.throws(() => recordFact(log, { project, fact: "bad", sources: [999] }), /unknown event 999/);

  syncCache(log, redis, { scopes: [project], now });
  assert.deepEqual(hotIn(redis, project).map(({ id, sessions }) => [id, sessions]), [[first.id, 3]]);

  pin(redis, { ...factOf(log, first.id), now });
  const replacement = recordFact(log, {
    project,
    fact: "tunnel listens on 8443",
    sources: [1],
    supersedesId: first.id,
    sessionId: "r4",
    at: recently,
  });
  syncCache(log, redis, { scopes: [project], now });

  assert.equal(factOf(log, first.id).superseded_by, replacement.id);
  assert.deepEqual(pinnedIn(redis, project), []);
  assert.deepEqual(hotIn(redis, project).map(({ id }) => id), [replacement.id]);
});

test("caches up to five hot project facts and three hot everywhere facts", async (t) => {
  const redis = await startRedis(t);
  const projectFacts = Array.from({ length: 7 }, (_, i) => ["/dev/app", `app fact ${i}`]);
  const everywhereFacts = Array.from({ length: 4 }, (_, i) => [EVERYWHERE, `shared fact ${i}`]);
  const { log, ids } = logWithFacts(...projectFacts, ...everywhereFacts);
  ids.forEach((id, i) => {
    for (let reader = 0; reader <= i % 7; reader++) recordAccess(log, [id], `reader-${reader}`, recently);
  });

  syncCache(log, redis, { scopes: [EVERYWHERE, "/dev/app"], now });

  assert.deepEqual(hotIn(redis, "/dev/app").map(({ id }) => id), [ids[6], ids[5], ids[4], ids[3], ids[2]]);
  assert.equal(hotIn(redis, EVERYWHERE).length, 3);
  const context = sessionContext({ redis, project: "/dev/app" });
  assert.match(context, new RegExp(`- \\[fact ${ids[6]}, looked up in 7 sessions\\] app fact 6`));
});

test("excludes already-pinned facts from hot facts", async (t) => {
  const redis = await startRedis(t);
  const { log, ids: [port] } = logWithFacts(["/dev/app", "the tunnel port is 8443"]);
  recordAccess(log, [port], "reader", recently);
  pin(redis, { ...factOf(log, port), now });

  syncCache(log, redis, { scopes: ["/dev/app"], now });

  assert.deepEqual(hotIn(redis, "/dev/app"), []);
  assert.match(sessionContext({ redis, project: "/dev/app" }), /\[fact 1, pinned\] the tunnel port is 8443/);
});
