import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { FACTS_PER_SCOPE, sessionContext } from "../context.mjs";
import { EVERYWHERE, factsIn, forget, redisAt, remember } from "../facts.mjs";
import { claude } from "../harnesses/claude.mjs";
import { ingest } from "../ingest.mjs";
import { recordRead } from "../recall.mjs";
import { emptyLog, jsonl, scratch, startRedis } from "./support.mjs";

const now = new Date("2026-12-03T10:00:00.000Z");
const fact = (overrides) => ({ scope: EVERYWHERE, key: "tunnel-port", value: "8443", sources: [1], now, ...overrides });

test("a remembered fact is kept in its scope until it is forgotten", async (t) => {
  const redis = await startRedis(t);

  remember(redis, fact({ scope: "/dev/app" }));

  assert.deepEqual(factsIn(redis, "/dev/app"), [{ key: "tunnel-port", value: "8443", sources: [1], written_at: now.toISOString() }]);
  assert.deepEqual(factsIn(redis, EVERYWHERE), []);
  assert.equal(forget(redis, "/dev/app", "tunnel-port"), true);
  assert.deepEqual(factsIn(redis, "/dev/app"), []);
  assert.equal(forget(redis, "/dev/app", "tunnel-port"), false);
});

test("a fact given an expiry is gone once it passes, and its neighbours stay", async (t) => {
  const redis = await startRedis(t);
  const oneSecond = 1 / 86_400;

  remember(redis, fact({ key: "sprint-goal", value: "ship texting", expiresInDays: oneSecond }));
  remember(redis, fact());
  assert.equal(factsIn(redis, EVERYWHERE).length, 2);
  await sleep(1500);

  assert.deepEqual(factsIn(redis, EVERYWHERE).map(({ key }) => key), ["tunnel-port"]);
});

test("remembering a key again replaces the fact, expiry included", async (t) => {
  const redis = await startRedis(t);
  const oneSecond = 1 / 86_400;

  remember(redis, fact({ value: "8080", expiresInDays: oneSecond }));
  remember(redis, fact({ value: "8443" }));
  await sleep(1500);

  assert.deepEqual(factsIn(redis, EVERYWHERE).map(({ value }) => value), ["8443"]);
});

function logWithEvents(count) {
  const log = emptyLog();
  const records = Array.from({ length: count }, (_, index) => ({
    type: "user", timestamp: now.toISOString(), message: { role: "user", content: `event ${index + 1}` },
  }));
  ingest(log, claude, { sessionId: "s1", transcript: jsonl(join(scratch(), "s1.jsonl"), records), cwd: scratch() });
  return log;
}

test("a starting session is told of the log and shown its project's facts and the everywhere ones, not another project's", async (t) => {
  const redis = await startRedis(t);
  const log = logWithEvents(3);
  remember(redis, fact({ key: "preferred-name", value: "xarillian", sources: [1] }));
  remember(redis, fact({ scope: "/dev/app", key: "tunnel-port", value: "8443", sources: [2, 3] }));
  remember(redis, fact({ scope: "/dev/other", key: "mole-count", value: "12", sources: [1] }));

  const context = sessionContext({ log, redis, project: "/dev/app" });

  assert.match(context, /memory search/);
  assert.match(context, /Everywhere\n- preferred-name: xarillian \[events 1\]/);
  assert.match(context, /app\n- tunnel-port: 8443 \[events 2, 3\]/);
  assert.doesNotMatch(context, /mole-count/);
});

test("a scope shows ten facts at most: those whose sources most sessions opened, then the newest", async (t) => {
  const redis = await startRedis(t);
  const log = logWithEvents(12);
  for (let event = 1; event <= 12; event++) {
    remember(redis, fact({ key: `fact-${event}`, sources: [event], now: new Date(now.getTime() + event * 1000) }));
  }
  recordRead(log, 1, "reader-a", now.toISOString());
  recordRead(log, 1, "reader-b", now.toISOString());

  const shown = sessionContext({ log, redis, project: "/dev/app" }).match(/^- fact-\d+/gm);

  assert.equal(shown.length, FACTS_PER_SCOPE);
  assert.deepEqual(shown.slice(0, 3), ["- fact-1", "- fact-12", "- fact-11"]);
  assert.ok(!shown.includes("- fact-2"));
});

test("with Redis down, a starting session still learns of the log and is told the facts are missing", () => {
  const unreachable = redisAt("-s", join(scratch(), "no-such.sock"));

  const context = sessionContext({ log: emptyLog(), redis: unreachable, project: "/dev/app" });

  assert.match(context, /memory search/);
  assert.match(context, /facts are unavailable/);
});
