import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { forget, pin, pinnedIn, redisAt } from "../cache.mjs";
import { PINNED_PER_SCOPE, sessionContext } from "../context.mjs";
import { EVERYWHERE } from "../log.mjs";
import { scratch, startRedis } from "./support.mjs";

const now = new Date("2026-12-03T10:00:00.000Z");
const fact = (overrides) => ({ id: 1, project: EVERYWHERE, fact: "the tunnel port is 8443", sources: [1], now, ...overrides });
const oneSecond = 1 / 86_400;

test("a pinned fact is kept in its project until it is forgotten", async (t) => {
  const redis = await startRedis(t);

  pin(redis, fact({ project: "/dev/app" }));

  assert.deepEqual(pinnedIn(redis, "/dev/app"), [{ id: 1, fact: "the tunnel port is 8443", sources: [1], pinned_at: now.toISOString() }]);
  assert.deepEqual(pinnedIn(redis, EVERYWHERE), []);
  assert.equal(forget(redis, "/dev/app", 1), true);
  assert.deepEqual(pinnedIn(redis, "/dev/app"), []);
  assert.equal(forget(redis, "/dev/app", 1), false);
});

test("a pin given an expiry is gone once it passes, and its neighbours stay", async (t) => {
  const redis = await startRedis(t);

  pin(redis, fact({ id: 2, fact: "ship texting", expiresInDays: oneSecond, now: new Date() }));
  pin(redis, fact());
  assert.equal(pinnedIn(redis, EVERYWHERE).length, 2);
  await sleep(1500);

  assert.deepEqual(pinnedIn(redis, EVERYWHERE).map(({ id }) => id), [1]);
});

test("pinning a fact again replaces the pin, expiry included", async (t) => {
  const redis = await startRedis(t);

  pin(redis, fact({ fact: "the tunnel port is 8080", expiresInDays: oneSecond, now: new Date() }));
  pin(redis, fact());
  await sleep(1500);

  assert.deepEqual(pinnedIn(redis, EVERYWHERE).map(({ fact }) => fact), ["the tunnel port is 8443"]);
});

test("a starting session is told how to query the log and shown its project's pins and the everywhere ones, not another project's", async (t) => {
  const redis = await startRedis(t);
  pin(redis, fact({ id: 1, fact: "call me xarillian" }));
  pin(redis, fact({ id: 2, project: "/dev/app", sources: [2, 3] }));
  pin(redis, fact({ id: 3, project: "/dev/other", fact: "there are 12 moles" }));

  const context = sessionContext({ redis, project: "/dev/app" });

  assert.match(context, /memory search/);
  assert.match(context, /This project is \/dev\/app\./);
  assert.match(context, /everywhere\n- \[fact 1, pinned\] call me xarillian \[events 1\]/);
  assert.match(context, /app\n- \[fact 2, pinned\] the tunnel port is 8443 \[events 2, 3\]/);
  assert.doesNotMatch(context, /moles/);
});

test("a project shows five pins at most, the newest first", async (t) => {
  const redis = await startRedis(t);
  for (let id = 1; id <= 12; id++) {
    pin(redis, fact({ id, fact: `fact ${id}`, now: new Date(now.getTime() + id * 1000) }));
  }

  const shown = sessionContext({ redis, project: "/dev/app" }).match(/^- \[fact \d+, pinned\]/gm);

  assert.equal(shown.length, PINNED_PER_SCOPE);
  assert.deepEqual(shown.slice(0, 2), ["- [fact 12, pinned]", "- [fact 11, pinned]"]);
});

test("with Redis down, a starting session still learns of the log and is told the pins are missing", () => {
  const unreachable = redisAt("-s", join(scratch(), "no-such.sock"));

  const context = sessionContext({ redis: unreachable, project: "/dev/app" });

  assert.match(context, /memory search/);
  assert.match(context, /Facts from the log are unavailable/);
});
