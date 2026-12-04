import { execFileSync } from "node:child_process";
import { basename } from "node:path";
import { EVERYWHERE } from "./log.mjs";

const DAY_MS = 86_400_000;

/** One hash per scope, one field per pinned fact, so Redis can expire each pin on its own. */
const hashOf = (scope) => `memory:pinned:${scope}`;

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

/** Puts a copy of a fact from the log in front of every session of its project, or of every project. */
export function pin(redis, { id, project, fact, sources, expiresInDays, now }) {
  const expiry = expiresInDays ? new Date(now.getTime() + expiresInDays * DAY_MS) : null;
  const pinned = { fact, sources, pinned_at: now.toISOString(), ...(expiry && { expires_at: expiry.toISOString() }) };

  redis("HSET", hashOf(project), id, JSON.stringify(pinned));
  if (expiry) redis("HPEXPIREAT", hashOf(project), expiry.getTime(), "FIELDS", 1, id);
}

export function forget(redis, scope, id) {
  return redis("HDEL", hashOf(scope), id) === 1;
}

/** The facts pinned to a scope, newest first. */
export function pinnedIn(redis, scope) {
  return Object.entries(redis("HGETALL", hashOf(scope)))
    .map(([id, pinned]) => ({ id: Number(id), ...JSON.parse(pinned) }))
    .sort((a, b) => b.pinned_at.localeCompare(a.pinned_at));
}
