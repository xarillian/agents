import { hotIn, pinnedIn, RedisUnavailable, scopeTitle } from "./cache.mjs";
import { EVERYWHERE } from "./log.mjs";

/** A wrong fact reaches every session until someone notices, so few are shown. */
export const PINNED_PER_SCOPE = 5;

const MEMORY = "~/.agents/bin/memory";

function instructions(project) {
  return `Past sessions on this machine are kept in a SQLite log, which holds what earlier sessions saw and settled. This project is ${project}.
- \`${MEMORY} search "<words>"\` shows a few words round each matching fact and event (FTS5 syntax; quote words with punctuation), and \`read <event id> [--around n]\` reads one event and its neighbours, \`read <fact id> --fact\` one fact. Read a window, not a whole session.
- \`list\` shows recent sessions, \`describe\` the tables, and \`query "<sql>"\` runs one SQL statement, e.g. \`SELECT seq, kind, content FROM events WHERE session_id = '<id>' AND seq BETWEEN 40 AND 50\`.
- \`facts\` (id, project, fact, written_at, superseded_by) hold what sessions learned, citing their events in \`fact_sources\` (fact_id, event_id). A project is a path, or '${EVERYWHERE}'. Queries may write to these and nothing else of the log. When a fact turns out wrong, write the right one and set the old one's superseded_by to it.
- Facts sessions look up most are shown here as they start. \`memory pin <fact id>\` keeps one here regardless; \`forget <fact id>\` unpins it, and \`pinned\` lists what's shown.`;
}

/** What a session is told as it starts: how to use the log, and the facts most worth not looking up again. */
export function sessionContext({ redis, project }) {
  return [instructions(project), ...factSections(redis, project)].join("\n\n");
}

/** What each scope shows a project's sessions: its pinned facts, then its hot ones. */
export function shownByScope(redis, project) {
  return [EVERYWHERE, project]
    .map((scope) => ({ scope, pinned: pinnedIn(redis, scope).slice(0, PINNED_PER_SCOPE), hot: hotIn(redis, scope) }))
    .filter(({ pinned, hot }) => pinned.length + hot.length > 0);
}

export function pinnedLine({ id, fact, sources }) {
  return `- [fact ${id}, pinned] ${fact} [events ${sources.join(", ")}]`;
}

export function hotLine({ id, fact, sources, sessions }) {
  return `- [fact ${id}, looked up in ${sessions} ${sessions === 1 ? "session" : "sessions"}] ${fact} [events ${sources.join(", ")}]`;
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
