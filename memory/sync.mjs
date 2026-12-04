import { forget, pin, pinnedIn, pinOf, replaceHot } from "./cache.mjs";
import { EVERYWHERE, factOf } from "./log.mjs";
import { hotFacts } from "./recall.mjs";

const DAY_MS = 86_400_000;
export const HOT_DAYS = 30;
/** Cap `everywhere` hot facts lower than project facts because every session receives both. */
export const HOT_PER_SCOPE = { [EVERYWHERE]: 3, project: 5 };

export function syncCache(log, redis, { scopes, now }) {
  const changed = applyFactChanges(log, redis, now);
  for (const scope of new Set([...scopes, ...changed])) refreshHot(log, redis, scope, now);
}

function applyFactChanges(log, redis, now) {
  const changes = log.prepare("SELECT rowid, fact_id, project FROM fact_changes ORDER BY rowid").all();
  const scopes = new Set();
  for (const { fact_id, project } of changes) {
    scopes.add(project);
    const pinned = pinOf(redis, project, fact_id);
    if (!pinned) continue;
    forget(redis, project, fact_id);
    const fact = factOf(log, fact_id);
    if (!fact || fact.superseded_by) continue;
    scopes.add(fact.project);
    pin(redis, { ...fact, expiresAt: pinned.expires_at, pinnedAt: pinned.pinned_at, now });
  }
  if (changes.length > 0) log.prepare("DELETE FROM fact_changes WHERE rowid <= ?").run(changes.at(-1).rowid);
  return scopes;
}

function refreshHot(log, redis, scope, now) {
  const since = new Date(now.getTime() - HOT_DAYS * DAY_MS).toISOString();
  const limit = HOT_PER_SCOPE[scope] ?? HOT_PER_SCOPE.project;
  const excluding = pinnedIn(redis, scope).map(({ id }) => id);
  replaceHot(redis, scope, hotFacts(log, { scope, since, limit, excluding }));
}
