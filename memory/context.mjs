import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hotIn, pinnedIn, RedisUnavailable, scopeTitle } from "./cache.mjs";
import { EVERYWHERE } from "./log.mjs";

/** Cap pins per scope so a stale or wrong fact does not bloat every session's prompt. */
export const PINNED_PER_SCOPE = 5;

const INSTRUCTIONS = readFileSync(join(import.meta.dirname, "MEMORY_INSTRUCTIONS.md"), "utf8").trim();

function instructions(project) {
  return INSTRUCTIONS.replaceAll("{{project}}", project);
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
