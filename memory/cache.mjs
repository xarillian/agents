import { execFileSync } from "node:child_process";
import { basename } from "node:path";
import { EVERYWHERE } from "./log.mjs";

const DAY_MS = 86_400_000;

/** One hash per scope, one field per pinned fact, so Redis can expire each pin on its own. */
const hashOf = (scope) => `memory:pinned:${scope}`;
/** The facts a scope's sessions look up most, recomputed from the log and swapped in whole. */
const hotOf = (scope) => `memory:hot:${scope}`;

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

/**
 * Puts a copy of a fact from the log in front of every session of its project, or of every project.
 * A pin refreshed after its fact changed keeps when it was pinned and when it expires.
 */
export function pin(redis, { id, project, fact, sources, expiresInDays, expiresAt, pinnedAt, now }) {
  const expiry = expiresAt ? new Date(expiresAt) : expiresInDays ? new Date(now.getTime() + expiresInDays * DAY_MS) : null;
  const pinned = { fact, sources, pinned_at: pinnedAt ?? now.toISOString(), ...(expiry && { expires_at: expiry.toISOString() }) };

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

export function pinOf(redis, scope, id) {
  const pinned = redis("HGET", hashOf(scope), id);
  return pinned ? { id: Number(id), ...JSON.parse(pinned) } : null;
}

/** Replaces a scope's hot facts all at once, so a session starting meanwhile sees the old set or the new one. */
export function replaceHot(redis, scope, facts) {
  if (facts.length === 0) {
    redis("DEL", hotOf(scope));
    return;
  }
  const staging = `${hotOf(scope)}:staging`;
  redis("DEL", staging);
  for (const { id, fact, sources, sessions } of facts) redis("HSET", staging, id, JSON.stringify({ fact, sources, sessions }));
  redis("RENAME", staging, hotOf(scope));
}

/** A scope's hot facts, the most looked up first. */
export function hotIn(redis, scope) {
  return Object.entries(redis("HGETALL", hotOf(scope)))
    .map(([id, hot]) => ({ id: Number(id), ...JSON.parse(hot) }))
    .sort((a, b) => b.sessions - a.sessions || b.id - a.id);
}
