import { basename } from "node:path";
import { EVERYWHERE, factsIn } from "./facts.mjs";
import { readerCount } from "./recall.mjs";

/** A wrong fact reaches every session until someone notices, so few are injected. */
export const FACTS_PER_SCOPE = 10;

const INSTRUCTIONS = `Past sessions on this machine are kept in a searchable log. Search it before asking the user for something an earlier session may have settled.
- \`~/.agents/bin/memory search "<words>"\` finds events in this project; add \`--everywhere\` for all projects.
- \`~/.agents/bin/memory read <id>\` prints an event, \`query "<sql>"\` runs read-only SQL, and \`describe\` shows the tables.
- \`~/.agents/bin/memory remember <key> "<fact>" --from <event ids>\` stores a fact for later sessions; \`forget <key>\` removes one.`;

/** What a session is told as it starts: that the log exists, and the facts most worth not looking up again. */
export function sessionContext({ log, redis, project }) {
  return [INSTRUCTIONS, ...factSections({ log, redis, project })].join("\n\n");
}

/** Facts whose sources the most sessions went looking for come first, then the newest. */
export function rankedFacts(log, facts) {
  return facts
    .map((fact) => ({ ...fact, readers: readerCount(log, fact.sources) }))
    .sort((a, b) => b.readers - a.readers || b.written_at.localeCompare(a.written_at));
}

function factSections({ log, redis, project }) {
  let scopes;
  try {
    scopes = [["Everywhere", factsIn(redis, EVERYWHERE)], [basename(project), factsIn(redis, project)]];
  } catch {
    return ["Stored facts are unavailable: Redis is not answering on this machine."];
  }
  const sections = scopes.filter(([, facts]) => facts.length > 0).map(([title, facts]) => factSection(title, rankedFacts(log, facts)));
  if (sections.length === 0) return [];
  return ["Facts from past sessions. Each cites the events it came from; read one if a fact looks wrong.", ...sections];
}

function factSection(title, facts) {
  return [title, ...facts.slice(0, FACTS_PER_SCOPE).map(factLine)].join("\n");
}

export function factLine(fact) {
  return `- ${fact.key}: ${fact.value} [events ${fact.sources.join(", ")}]`;
}
