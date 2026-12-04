import { pinnedIn, RedisUnavailable, scopeTitle } from "./cache.mjs";
import { EVERYWHERE } from "./log.mjs";

/** A wrong fact reaches every session until someone notices, so few are shown. */
export const PINNED_PER_SCOPE = 10;

function instructions(project) {
  return `Past sessions on this machine are kept in a SQLite log, which holds what earlier sessions saw and settled. Read it with SQL: \`~/.agents/bin/memory query "<sql>"\`.
- \`sessions\` (id, harness, project, cwd, parent_session_id, started_at, ended_at) and \`events\` (id, session_id, seq, at, kind, tool, content). \`events_fts\` is an FTS5 index over events.content: \`JOIN events_fts ON events_fts.rowid = events.id WHERE events_fts MATCH '...'\`.
- \`facts\` (id, project, fact, written_at) are what sessions learned, each citing the events it came from in \`fact_sources\` (fact_id, event_id); \`facts_fts\` indexes them the same way. A fact's project is a path, or '${EVERYWHERE}'. Queries may write to these tables and no others.
- This project is ${project}.
- \`memory pin <fact id>\` shows a fact to every session that starts in its project (or in any, for '${EVERYWHERE}'); \`memory forget <fact id>\` takes it back, and \`memory pinned\` lists them.`;
}

/** What a session is told as it starts: that the log exists, and the facts pinned for it. */
export function sessionContext({ redis, project }) {
  return [instructions(project), ...pinnedSections(redis, project)].join("\n\n");
}

/** The facts pinned for a project: the everywhere ones, then its own. */
export function pinnedByScope(redis, project) {
  return [EVERYWHERE, project]
    .map((scope) => ({ scope, pinned: pinnedIn(redis, scope) }))
    .filter(({ pinned }) => pinned.length > 0);
}

export function pinnedLine({ id, fact, sources }) {
  return `- [fact ${id}] ${fact} [events ${sources.join(", ")}]`;
}

function pinnedSections(redis, project) {
  let scopes;
  try {
    scopes = pinnedByScope(redis, project);
  } catch (error) {
    if (!(error instanceof RedisUnavailable)) throw error;
    return [`Pinned facts are unavailable: ${error.message}.`];
  }
  if (scopes.length === 0) return [];
  return [
    "Facts pinned from the log. Each cites the events it came from; read them if a fact looks wrong.",
    ...scopes.map(({ scope, pinned }) => [scopeTitle(scope), ...pinned.slice(0, PINNED_PER_SCOPE).map(pinnedLine)].join("\n")),
  ];
}
