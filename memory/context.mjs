import { hotIn, pinnedIn, RedisUnavailable, scopeTitle } from "./cache.mjs";
import { EVERYWHERE } from "./log.mjs";

/** Cap pins per scope so a stale or wrong fact does not bloat every session's prompt. */
export const PINNED_PER_SCOPE = 5;

const MEMORY = "~/.agents/bin/memory";

function instructions(project) {
  return `Past sessions on this machine are kept in a SQLite log, which holds what earlier sessions saw and settled. This project is ${project}.
- \`${MEMORY} search "<words>"\` shows snippets around matching facts and events (FTS5 syntax; quote words with punctuation). \`read <event id> [--around n]\` reads an event and its neighbours, and \`read <fact id> --fact\` reads a fact. Read a window instead of a full session.
- \`list\` shows recent sessions with titles and opening prompts, \`candidates\` surfaces frequently read events with no fact yet, and \`describe\` shows the schema and stats.
- \`${MEMORY} record "<fact>" --from <event ids> [--everywhere] [--supersedes <fact id>] [--pin]\` stores a durable fact citing its source events. \`facts\` is append-only; supersede outdated facts instead of editing or deleting them.
- \`query "<sql>"\` runs one SQL statement; writes are limited to inserting \`facts\`/\`fact_sources\` or setting \`facts.superseded_by\`.
- Frequently read facts are injected at session start. \`memory pin <fact id>\` pins a fact regardless of access count, \`forget <fact id>\` unpins it, and \`pinned\` lists active facts.`;
}

export function sessionContext({ redis, project }) {
  return [instructions(project), ...factSections(redis, project)].join("\n\n");
}

export function shownByScope(redis, project) {
  return [EVERYWHERE, project]
    .map((scope) => ({ scope, pinned: pinnedIn(redis, scope).slice(0, PINNED_PER_SCOPE), hot: hotIn(redis, scope) }))
    .filter(({ pinned, hot }) => pinned.length + hot.length > 0);
}

export function pinnedLine({ id, fact, sources }) {
  const cited = sources.length > 0 ? ` [events ${sources.join(", ")}]` : "";
  return `- [fact ${id}, pinned] ${fact}${cited}`;
}

export function hotLine({ id, fact, sources, sessions }) {
  const cited = sources.length > 0 ? ` [events ${sources.join(", ")}]` : "";
  return `- [fact ${id}, looked up in ${sessions} ${sessions === 1 ? "session" : "sessions"}] ${fact}${cited}`;
}

function factSections(redis, project) {
  let scopes;
  try {
    scopes = shownByScope(redis, project);
  } catch (error) {
    if (!(error instanceof RedisUnavailable)) throw error;
    return [`Facts from the log are unavailable: ${error.message}.`];
  }
  if (scopes.length === 0) return [];
  return [
    "Facts from the log. Each cites the events it came from; read them if a fact looks wrong.",
    ...scopes.map(({ scope, pinned, hot }) => [scopeTitle(scope), ...pinned.map(pinnedLine), ...hot.map(hotLine)].join("\n")),
  ];
}
