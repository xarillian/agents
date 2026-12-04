#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import { forget, pin, RedisUnavailable, redisAt, scopeTitle } from "./cache.mjs";
import { hotLine, pinnedLine, sessionContext, shownByScope } from "./context.mjs";
import { currentSession, harnesses } from "./harnesses/index.mjs";
import { ingest, startSession } from "./ingest.mjs";
import { EVERYWHERE, factOf, openLog } from "./log.mjs";
import { projectOf } from "./project.mjs";
import { runQuery } from "./query.mjs";
import { describe, eventWindow, factsCiting, listSessions, recordAccess, search, supersedes } from "./recall.mjs";
import { syncCache } from "./sync.mjs";

const LOG_PATH = join(import.meta.dirname, "..", "insights", "memory.db");
const redis = redisAt();

const FOCUS_CHARS = 20_000;
const NEIGHBOUR_CHARS = 400;
const QUERY_CHARS = 40_000;

const USAGE = `memory: the log of past agent sessions, and the facts drawn from it

  memory search "<words>" [--everywhere] [--limit <n>]
  memory read <event id> [--around <n>]
  memory read <fact id> --fact
  memory list [--everywhere] [--since <date>] [--limit <n>]
  memory describe
  memory query "<sql>"
  memory pin <fact id> [--expires <days>]
  memory forget <fact id> [--everywhere]
  memory pinned

Search takes SQLite FTS5 syntax: words, "quoted phrases", AND, OR, NOT, prefix*.
Search, list, forget and pinned work on the current project unless --everywhere is given.
Query runs one SQL statement; it may write to facts and fact_sources, and nothing else of the log.
Sessions starting in a project are shown its pinned facts and the facts its sessions look up most.`;

const commands = {
  search: searchLog,
  read: readLog,
  list: listLog,
  describe: describeLog,
  query: queryLog,
  pin: pinFact,
  forget: forgetFact,
  pinned: listShown,
  ingest: ingestFromHook,
  context: contextForHook,
};

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    everywhere: { type: "boolean", default: false },
    limit: { type: "string", default: "10" },
    since: { type: "string" },
    around: { type: "string", default: "0" },
    fact: { type: "boolean", default: false },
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
  const { log, session } = currentLog();
  const project = options.everywhere ? null : here();
  const { facts, events } = matchesFor(log, { query, project, limit: Number(options.limit) });
  if (facts.length + events.length === 0) {
    console.log(project ? `No matches in ${basename(project)}. Add --everywhere to search every project.` : "No matches.");
    return;
  }
  for (const fact of facts) {
    const replaced = fact.superseded_by ? `, superseded by fact ${fact.superseded_by}` : "";
    console.log(`fact ${fact.id}  ${scopeTitle(fact.project)}${replaced}\n    ${flat(fact.snippet)}`);
  }
  for (const event of events) console.log(`${heading(event)}\n    ${flat(event.snippet)}`);
  lookedUp(log, session, facts.map(({ id }) => id));
}

/** FTS5 reads a bare hyphen, dot or slash as query syntax, and its complaint does not say so. */
function matchesFor(log, criteria) {
  try {
    return search(log, criteria);
  } catch (error) {
    throw new Error(`FTS5 could not read the query (${error.message}). Put words with punctuation in double quotes: '"feature-flag"'.`);
  }
}

function readLog(id) {
  if (!id) throw new Error("give the id of the event, or of the fact with --fact, to read");
  if (options.fact) readFact(Number(id));
  else readEvent(Number(id));
}

function readEvent(eventId) {
  const { log, session } = currentLog();
  const window = eventWindow(log, eventId, Number(options.around));
  if (window.length === 0) throw new Error(`no event ${eventId}`);
  for (const event of window) {
    console.log(`${heading(event)}\n${clip(event.content, event.id === eventId ? FOCUS_CHARS : NEIGHBOUR_CHARS)}\n`);
  }
  lookedUp(log, session, factsCiting(log, window.map(({ id }) => id)));
}

function readFact(factId) {
  const { log, session } = currentLog();
  const fact = factOf(log, factId);
  if (!fact) throw new Error(`no fact ${factId}`);
  const replaced = supersedes(log, factId);
  console.log(`fact ${fact.id}  ${scopeTitle(fact.project)}  written ${day(fact.written_at)}`);
  console.log(fact.fact);
  console.log(`cites events ${fact.sources.join(", ") || "none"}`);
  if (fact.superseded_by) console.log(`superseded by fact ${fact.superseded_by}`);
  if (replaced.length > 0) console.log(`supersedes fact ${replaced.join(", ")}`);
  lookedUp(log, session, [factId]);
}

function listLog() {
  const { log } = currentLog();
  const project = options.everywhere ? null : here();
  for (const s of listSessions(log, { project, since: options.since, limit: Number(options.limit) })) {
    const parent = s.parent_session_id ? `  (subagent of ${s.parent_session_id})` : "";
    console.log(`${s.id}  ${day(s.started_at)}  ${s.harness}  ${basename(s.project)}  ${s.events} events${parent}`);
  }
}

function describeLog() {
  const { tables, kinds, projects, facts } = describe(currentLog().log);
  console.log(tables.join(";\n\n") + ";");
  console.log("\nevents_fts and facts_fts are FTS5 indexes over events.content and facts.fact: WHERE events_fts MATCH '<query>', joined ON events.id = events_fts.rowid.");
  console.log(`\nEvents by kind: ${kinds.map(({ kind, events }) => `${kind} ${events}`).join(", ") || "none yet"}`);
  for (const { project, harness, sessions, first, last } of projects) {
    console.log(`${project} (${harness}): ${sessions} sessions, ${day(first)} to ${day(last)}`);
  }
  for (const { project, facts: count, superseded } of facts) {
    console.log(`${scopeTitle(project)}: ${count} facts, ${superseded} superseded`);
  }
}

function queryLog(sql) {
  if (!sql) throw new Error("give the SQL to run");
  const { log } = currentLog();
  const { rows, changes, wrote } = runQuery(log, sql);
  if (rows) console.log(clip(rows.map((row) => JSON.stringify(row)).join("\n"), QUERY_CHARS));
  else console.log(`${changes} ${changes === 1 ? "row" : "rows"} changed`);
  if (wrote) keepCacheTrue(log);
}

function pinFact(id) {
  if (!id) throw new Error("give the id of the fact to pin");
  const log = openLog(LOG_PATH);
  const fact = factOf(log, Number(id));
  if (!fact) throw new Error(`no fact ${id}`);
  if (fact.superseded_by) throw new Error(`fact ${id} is superseded by fact ${fact.superseded_by}; pin that one`);
  pin(redis, { ...fact, expiresInDays: Number(options.expires ?? 0), now: new Date() });
  keepCacheTrue(log, [fact.project]);
  console.log(`Pinned fact ${id} for ${scopeTitle(fact.project)}.`);
}

function forgetFact(id) {
  if (!id) throw new Error("give the id of the fact to forget");
  const scope = options.everywhere ? EVERYWHERE : here();
  const forgot = forget(redis, scope, id);
  keepCacheTrue(openLog(LOG_PATH), [scope]);
  console.log(forgot ? `Forgot fact ${id} for ${scopeTitle(scope)}.` : `No fact ${id} pinned for ${scopeTitle(scope)}.`);
}

function listShown() {
  for (const { scope, pinned, hot } of shownByScope(redis, here())) {
    console.log(scopeTitle(scope));
    for (const fact of pinned) console.log(`${pinnedLine(fact)}${fact.expires_at ? ` (expires ${day(fact.expires_at)})` : ""}`);
    for (const fact of hot) console.log(hotLine(fact));
  }
}

/** Looking a fact up is what makes it hot, so each look-up is counted and the cache recounted. */
function lookedUp(log, session, factIds) {
  if (!session || factIds.length === 0) return;
  recordAccess(log, factIds, session.sessionId, new Date().toISOString());
  keepCacheTrue(log);
}

/** Without Redis the log still answers; what the cache missed is caught up on the next sync. */
function keepCacheTrue(log, scopes = []) {
  try {
    syncCache(log, redis, { scopes: [EVERYWHERE, here(), ...scopes], now: new Date() });
  } catch (error) {
    if (!(error instanceof RedisUnavailable)) throw error;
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
    startSession(openLog(LOG_PATH), harness, session);
    return harness.sessionStartReply(sessionContext({ redis, project: projectOf(session.cwd) }));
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
  return { log, session };
}

function here() {
  return projectOf(process.cwd());
}

function heading({ id, at, session_id, seq, project, kind, tool }) {
  return `event ${id}  ${at.slice(0, 16).replace("T", " ")}  ${basename(project)}  session ${session_id} seq ${seq}  ${tool ? `${kind}:${tool}` : kind}`;
}

function flat(text) {
  return text.replace(/\s+/g, " ");
}

function day(timestamp) {
  return timestamp?.slice(0, 10) ?? "unknown";
}

function clip(text, limit) {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n[${text.length - limit} more characters; select substr(content, ${limit + 1}) with memory query to read on]`;
}
