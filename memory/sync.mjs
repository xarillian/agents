import { forget, pin, pinnedIn, pinOf, replaceHot } from "./cache.mjs";
import { EVERYWHERE, factOf } from "./log.mjs";
import { hotFacts } from "./recall.mjs";

const DAY_MS = 86_400_000;
/** How far back a look-up still counts toward a fact being hot. */
export const HOT_DAYS = 30;
/** Every project's sessions see the everywhere facts too, so fewer of those earn a place. */
export const HOT_PER_SCOPE = { [EVERYWHERE]: 3, project: 5 };

/**
 * Brings the cache in line with the log: pins follow their facts' edits and drop out when a fact is
 * deleted or superseded, and each scope's hot facts are recounted. A change Redis can't take stays
 * queued in `fact_changes` for the next sync.
 */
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
