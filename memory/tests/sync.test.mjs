import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { hotIn, pin, pinnedIn } from "../cache.mjs";
import { sessionContext } from "../context.mjs";
import { claude } from "../harnesses/claude.mjs";
import { ingest } from "../ingest.mjs";
import { EVERYWHERE, factOf } from "../log.mjs";
import { runQuery } from "../query.mjs";
import { recordAccess } from "../recall.mjs";
import { syncCache } from "../sync.mjs";
import { claudeSaid, emptyLog, jsonl, scratch, startRedis } from "./support.mjs";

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

test("a pinned fact that is edited shows its new words, and keeps its expiry", async (t) => {
  const redis = await startRedis(t);
  const { log, ids: [port] } = logWithFacts(["/dev/app", "the tunnel port is 8080"]);
  pin(redis, { ...factOf(log, port), expiresInDays: 7, now });
  const expires = pinnedIn(redis, "/dev/app")[0].expires_at;

  runQuery(log, `UPDATE facts SET fact = 'the tunnel port is 8443' WHERE id = ${port}`);
  syncCache(log, redis, { scopes: [], now });

  assert.deepEqual(pinnedIn(redis, "/dev/app").map(({ fact, expires_at }) => [fact, expires_at]), [["the tunnel port is 8443", expires]]);
  assert.deepEqual(log.prepare("SELECT * FROM fact_changes").all(), []);
});

test("a pinned fact that is superseded or deleted is no longer shown", async (t) => {
  const redis = await startRedis(t);
  const { log, ids: [old, gone, replacement] } = logWithFacts(["/dev/app", "port 8080"], ["/dev/app", "moles"], ["/dev/app", "port 8443"]);
  pin(redis, { ...factOf(log, old), now });
  pin(redis, { ...factOf(log, gone), now });

  runQuery(log, `UPDATE facts SET superseded_by = ${replacement} WHERE id = ${old}`);
  runQuery(log, `DELETE FROM facts WHERE id = ${gone}`);
  syncCache(log, redis, { scopes: [], now });

  assert.deepEqual(pinnedIn(redis, "/dev/app"), []);
});

test("the facts a project's sessions look up most are shown, five at most and three from everywhere", async (t) => {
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

test("a pinned fact is shown once, as pinned, not again as hot", async (t) => {
  const redis = await startRedis(t);
  const { log, ids: [port] } = logWithFacts(["/dev/app", "the tunnel port is 8443"]);
  recordAccess(log, [port], "reader", recently);
  pin(redis, { ...factOf(log, port), now });

  syncCache(log, redis, { scopes: ["/dev/app"], now });

  assert.deepEqual(hotIn(redis, "/dev/app"), []);
  assert.match(sessionContext({ redis, project: "/dev/app" }), /\[fact 1, pinned\] the tunnel port is 8443/);
});
