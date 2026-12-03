import { execFileSync } from "node:child_process";
import { basename } from "node:path";

export const EVERYWHERE = "everywhere";

const DAY_MS = 86_400_000;

/** One hash per scope, one field per fact, so Redis can expire each fact on its own. */
const hashOf = (scope) => `memory:facts:${scope}`;

export class RedisUnavailable extends Error {}

/** A Redis command runner; `connection` is whatever `redis-cli` needs to reach a server other than the local default. */
export function redisAt(...connection) {
  return (...command) => {
    try {
      return JSON.parse(execFileSync("redis-cli", [...connection, "-3", "--json", ...command.map(String)], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }));
    } catch {
      throw new RedisUnavailable("Redis is not answering on this machine");
    }
  };
}

export function scopeTitle(scope) {
  return scope === EVERYWHERE ? EVERYWHERE : basename(scope);
}

export function remember(redis, { scope, key, value, sources, expiresInDays, now }) {
  const expiry = expiresInDays ? new Date(now.getTime() + expiresInDays * DAY_MS) : null;
  const fact = { value, sources, written_at: now.toISOString(), ...(expiry && { expires_at: expiry.toISOString() }) };

  redis("HSET", hashOf(scope), key, JSON.stringify(fact));
  if (expiry) redis("HPEXPIREAT", hashOf(scope), expiry.getTime(), "FIELDS", 1, key);
}

export function forget(redis, scope, key) {
  return redis("HDEL", hashOf(scope), key) === 1;
}

export function factsIn(redis, scope) {
  return Object.entries(redis("HGETALL", hashOf(scope))).map(([key, fact]) => ({ key, ...JSON.parse(fact) }));
}
