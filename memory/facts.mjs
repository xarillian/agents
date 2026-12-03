import { execFileSync } from "node:child_process";

export const EVERYWHERE = "everywhere";

const DAY_SECONDS = 86_400;

/** One hash per scope, one field per fact, so Redis can expire each fact on its own. */
const hashOf = (scope) => `memory:facts:${scope}`;

/** A Redis command runner; `connection` is whatever `redis-cli` needs to reach a server other than the local default. */
export function redisAt(...connection) {
  return (...command) => {
    const reply = execFileSync("redis-cli", [...connection, "-3", "--json", ...command.map(String)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return JSON.parse(reply);
  };
}

export function remember(redis, { scope, key, value, sources, expiresInDays, now }) {
  const fact = { value, sources, written_at: now.toISOString() };
  if (expiresInDays) fact.expires_at = new Date(now.getTime() + expiresInDays * DAY_SECONDS * 1000).toISOString();

  redis("HSET", hashOf(scope), key, JSON.stringify(fact));
  if (expiresInDays) redis("HEXPIRE", hashOf(scope), Math.round(expiresInDays * DAY_SECONDS), "FIELDS", 1, key);
}

export function forget(redis, scope, key) {
  return redis("HDEL", hashOf(scope), key) === 1;
}

export function factsIn(redis, scope) {
  return Object.entries(redis("HGETALL", hashOf(scope))).map(([key, fact]) => ({ key, ...JSON.parse(fact) }));
}
