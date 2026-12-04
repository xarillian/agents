#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import { factLine, factsByScope, sessionContext } from "./context.mjs";
import { EVERYWHERE, forget, RedisUnavailable, redisAt, remember, scopeTitle } from "./facts.mjs";
import { currentSession, harnesses } from "./harnesses/index.mjs";
import { ingest, startSession } from "./ingest.mjs";
import { openLog, openLogReadOnly } from "./log.mjs";
import { maskSecrets } from "./mask.mjs";
import { projectOf } from "./project.mjs";
import { describe, eventWindow, missingEvents, readerCount, recordRead, search } from "./recall.mjs";

const LOG_PATH = join(import.meta.dirname, "..", "insights", "memory.db");
const redis = redisAt();

/** An event that this many sessions have opened is worth storing as a fact. */
const READERS_WORTH_A_FACT = 3;
const FOCUS_CHARS = 20_000;
const NEIGHBOUR_CHARS = 400;
const QUERY_CHARS = 40_000;

const USAGE = `memory: search and recall past agent sessions

  memory search "<words>" [--everywhere] [--kind <kind>] [--since <date>] [--limit <n>]
  memory read <event id> [--around <n>]
  memory query "<sql>"
  memory describe
  memory remember <key> "<fact>" --from <event ids> [--everywhere] [--expires <days>]
  memory forget <key> [--everywhere]
  memory facts

Search takes SQLite FTS5 syntax: words, "quoted phrases", AND, OR, NOT, prefix*.
Search, remember, forget and facts work on the current project unless --everywhere is given.`;

const commands = {
  search: searchLog,
  read: readEvent,
  query: queryLog,
  describe: describeLog,
  remember: rememberFact,
  forget: forgetFact,
  facts: listFacts,
  ingest: ingestFromHook,
  context: contextForHook,
};

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    everywhere: { type: "boolean", default: false },
    kind: { type: "string" },
    since: { type: "string" },
    limit: { type: "string", default: "10" },
    around: { type: "string", default: "0" },
    from: { type: "string" },
    expires: { type: "string" },
    harness: { type: "string" },
  },
});
const [command, ...args] = positionals;

if (!(command in commands)) {
  console.log(USAGE);
  process.exit(command ? 1 : 0);
}
try {
  commands[command](...args);
} catch (error) {
  console.error(`memory ${command}: ${error.message}`);
  process.exit(1);
}

function searchLog(query) {
  if (!query) throw new Error("give the words to search for");
  const log = currentLog();
  const project = options.everywhere ? null : projectOf(process.cwd());
  const matches = matchesFor(log, { query, project, kind: options.kind, since: options.since, limit: Number(options.limit) });

  if (matches.length === 0) {
    console.log(project ? `No matches in ${basename(project)}. Add --everywhere to search every project.` : "No matches.");
    return;
  }
  for (const match of matches) {
    console.log(`${heading(match)}\n    ${match.snippet.replace(/\s+/g, " ")}`);
  }
}

/** FTS5 reads a bare hyphen, dot or slash as query syntax, and its complaint does not say so. */
function matchesFor(log, criteria) {
  try {
    return search(log, criteria);
  } catch (error) {
    throw new Error(`FTS5 could not read the query (${error.message}). Put words with punctuation in double quotes: '"feature-flag"'.`);
  }
}

function readEvent(id) {
  const eventId = Number(id);
  const log = currentLog();
  const window = eventWindow(log, eventId, Number(options.around));
  if (window.length === 0) throw new Error(`no event ${id}`);

  for (const event of window) {
    console.log(`${heading(event)}\n${clip(event.content, event.id === eventId ? FOCUS_CHARS : NEIGHBOUR_CHARS)}\n`);
  }
  const reader = currentSession(process.env);
  if (!reader) return;
  recordRead(log, eventId, reader.sessionId, new Date().toISOString());
  const readers = readerCount(log, [eventId]);
  if (readers >= READERS_WORTH_A_FACT && !citedByAFact(log, eventId)) {
    console.log(`${readers} sessions have looked this up. If it answered your question, store the answer: memory remember <key> "<fact>" --from ${eventId}`);
  }
}

/** With Redis down there is nowhere to store a fact, so the event counts as spoken for. */
function citedByAFact(log, eventId) {
  try {
    return factsByScope(log, redis, projectOf(process.cwd())).some(({ facts }) => facts.some((fact) => fact.sources.includes(eventId)));
  } catch (error) {
    if (!(error instanceof RedisUnavailable)) throw error;
    return true;
  }
}

function queryLog(sql) {
  if (!sql) throw new Error("give the SQL to run");
  currentLog().close();
  const rows = openLogReadOnly(LOG_PATH).prepare(sql).all();
  console.log(clip(rows.map((row) => JSON.stringify(row)).join("\n"), QUERY_CHARS));
}

function describeLog() {
  const { tables, kinds, projects } = describe(currentLog());
  console.log(tables.join(";\n\n") + ";");
  console.log("\nevents_fts is an FTS5 index over events.content: WHERE events_fts MATCH '<query>', joined ON events.id = events_fts.rowid.");
  console.log(`\nEvents by kind: ${kinds.map(({ kind, events }) => `${kind} ${events}`).join(", ") || "none yet"}`);
  for (const { project, harness, sessions, first, last } of projects) {
    console.log(`${project} (${harness}): ${sessions} sessions, ${day(first)} to ${day(last)}`);
  }
}

function rememberFact(key, ...words) {
  const sources = (options.from ?? "").split(",").filter(Boolean).map(Number);
  if (!key || words.length === 0) throw new Error('give a key and the fact: memory remember <key> "<fact>" --from <event ids>');
  if (sources.length === 0) throw new Error("name the events the fact came from with --from; find them with memory search");
  const missing = missingEvents(currentLog(), sources);
  if (missing.length > 0) throw new Error(`no event ${missing.join(", ")}`);

  const [value] = maskSecrets([words.join(" ")]);
  const scope = factScope();
  remember(redis, { scope, key, value, sources, expiresInDays: Number(options.expires ?? 0), now: new Date() });
  console.log(`Stored ${key} for ${scopeTitle(scope)}.`);
}

function forgetFact(key) {
  if (!key) throw new Error("give the key of the fact to forget");
  const scope = factScope();
  console.log(forget(redis, scope, key) ? `Forgot ${key} for ${scopeTitle(scope)}.` : `No fact ${key} for ${scopeTitle(scope)}.`);
}

function listFacts() {
  for (const { scope, facts } of factsByScope(currentLog(), redis, projectOf(process.cwd()))) {
    console.log(scopeTitle(scope));
    for (const fact of facts) {
      console.log(`${factLine(fact)} (read in ${fact.readers} ${fact.readers === 1 ? "session" : "sessions"}${fact.expires_at ? `, expires ${day(fact.expires_at)}` : ""})`);
    }
  }
}

function ingestFromHook() {
  answerHook((harness, payload) => {
    ingest(openLog(LOG_PATH), harness, harness.fromHook(payload));
    return harness.quietReply(payload);
  });
}

function contextForHook() {
  answerHook((harness, payload) => {
    const session = harness.fromHook(payload);
    const log = openLog(LOG_PATH);
    startSession(log, harness, session);
    return harness.sessionStartReply(sessionContext({ log, redis, project: projectOf(session.cwd) }));
  });
}

/** A hook that fails must not take the session down with it, so it still gives its harness a harmless answer. */
function answerHook(work) {
  const harness = harnesses[options.harness];
  if (!harness) throw new Error(`--harness must be one of ${Object.keys(harnesses).join(", ")}`);

  let payload = {};
  let reply;
  try {
    payload = JSON.parse(readFileSync(0, "utf8"));
    reply = work(harness, payload);
  } catch (error) {
    console.error(`memory ${command}: ${error.message}`);
    reply = harness.quietReply(payload);
  }
  if (reply) console.log(reply);
}

/** The log, brought up to date with the session asking, so it can find and cite what it has just seen. */
function currentLog() {
  const log = openLog(LOG_PATH);
  const session = currentSession(process.env);
  if (session) ingest(log, session.harness, { ...session, cwd: process.cwd() });
  return log;
}

function factScope() {
  return options.everywhere ? EVERYWHERE : projectOf(process.cwd());
}

function heading({ id, at, harness, project, kind, tool }) {
  return `#${id}  ${at.slice(0, 16).replace("T", " ")}  ${harness}  ${basename(project)}  ${tool ? `${kind}:${tool}` : kind}`;
}

function clip(text, limit) {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n[${text.length - limit} more characters; select substr(content, ${limit + 1}) with memory query to read on]`;
}

function day(timestamp) {
  return timestamp?.slice(0, 10) ?? "unknown";
}
