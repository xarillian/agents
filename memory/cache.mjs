import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { basename } from "node:path";
import { EVERYWHERE } from "./log.mjs";

const DAY_MS = 86_400_000;

/** One hash per scope, keyed by fact ID so Redis can expire individual pins. */
const hashOf = (scope) => `memory:pinned:${scope}`;
const hotOf = (scope) => `memory:hot:${scope}`;

export class RedisUnavailable extends Error {}

const NOT_INSTALLED = "Redis is not installed; run scripts/setup.sh, or `brew install redis` and `brew services start redis`";
const NOT_ANSWERING = "Redis is not answering on this machine; start it with `brew services start redis`";

export function redisAt(...connection) {
  return (...command) => {
    let stdout;
    try {
      stdout = execFileSync("redis-cli", [...connection, "-3", "--json", ...command.map(String)], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch (error) {
      throw new RedisUnavailable(error.code === "ENOENT" ? NOT_INSTALLED : NOT_ANSWERING);
    }
    return JSON.parse(stdout);
  };
}

export function scopeTitle(scope) {
  return scope === EVERYWHERE ? EVERYWHERE : basename(scope);
}

export function pin(redis, { id, project, fact, sources, expiresInDays, expiresAt, pinnedAt, now }) {
  let expiry = null;
  if (expiresAt) {
    expiry = new Date(expiresAt);
  } else if (expiresInDays) {
    expiry = new Date(now.getTime() + expiresInDays * DAY_MS);
  }

  const pinned = { fact, sources, pinned_at: pinnedAt ?? now.toISOString() };
  if (expiry) pinned.expires_at = expiry.toISOString();

  redis("HSET", hashOf(project), id, JSON.stringify(pinned));
  if (expiry) redis("HPEXPIREAT", hashOf(project), expiry.getTime(), "FIELDS", 1, id);
}

export function forget(redis, scope, id) {
  return redis("HDEL", hashOf(scope), id) === 1;
}

export function pinnedIn(redis, scope) {
  return Object.entries(redis("HGETALL", hashOf(scope)))
    .map(([id, pinned]) => ({ id: Number(id), ...JSON.parse(pinned) }))
    .sort((a, b) => b.pinned_at.localeCompare(a.pinned_at));
}

export function pinOf(redis, scope, id) {
  const pinned = redis("HGET", hashOf(scope), id);
  return pinned ? { id: Number(id), ...JSON.parse(pinned) } : null;
}

/** Swap a scope's hot facts atomically via a unique staging key so concurrent syncs don't race. */
export function replaceHot(redis, scope, facts) {
  if (facts.length === 0) {
    redis("DEL", hotOf(scope));
    return;
  }
  const staging = `${hotOf(scope)}:staging:${process.pid}:${randomBytes(4).toString("hex")}`;
  const entries = facts.flatMap(({ id, fact, sources, sessions }) => [id, JSON.stringify({ fact, sources, sessions })]);
  redis("HSET", staging, ...entries);
  redis("RENAME", staging, hotOf(scope));
}

export function hotIn(redis, scope) {
  return Object.entries(redis("HGETALL", hotOf(scope)))
    .map(([id, hot]) => ({ id: Number(id), ...JSON.parse(hot) }))
    .sort((a, b) => b.sessions - a.sessions || b.id - a.id);
}
