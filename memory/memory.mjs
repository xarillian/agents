#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { forget, pin, redisAt, scopeTitle } from "./cache.mjs";
import { pinnedByScope, pinnedLine, sessionContext } from "./context.mjs";
import { currentSession, harnesses } from "./harnesses/index.mjs";
import { ingest, startSession } from "./ingest.mjs";
import { EVERYWHERE, factOf, openLog } from "./log.mjs";
import { projectOf } from "./project.mjs";
import { runQuery } from "./query.mjs";

const LOG_PATH = join(import.meta.dirname, "..", "insights", "memory.db");
const redis = redisAt();

const QUERY_CHARS = 40_000;

const USAGE = `memory: the log of past agent sessions, and the facts pinned from it

  memory query "<sql>"
  memory pin <fact id> [--expires <days>]
  memory forget <fact id> [--everywhere]
  memory pinned

Query runs one SQL statement on the log. It may write to facts and fact_sources, and nothing else.
Pin puts a fact in front of every session that starts in the fact's project; forget and pinned work
on the current project's pins, and on everywhere's with --everywhere.`;

const commands = {
  query: queryLog,
  pin: pinFact,
  forget: forgetFact,
  pinned: listPinned,
  ingest: ingestFromHook,
  context: contextForHook,
};

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    everywhere: { type: "boolean", default: false },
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

function queryLog(sql) {
  if (!sql) throw new Error("give the SQL to run");
  const { rows, changes } = runQuery(currentLog(), sql);
  if (rows) console.log(clip(rows.map((row) => JSON.stringify(row)).join("\n"), QUERY_CHARS));
  else console.log(`${changes} ${changes === 1 ? "row" : "rows"} changed`);
}

function pinFact(id) {
  if (!id) throw new Error("give the id of the fact to pin");
  const fact = factOf(openLog(LOG_PATH), Number(id));
  if (!fact) throw new Error(`no fact ${id}`);
  pin(redis, { ...fact, expiresInDays: Number(options.expires ?? 0), now: new Date() });
  console.log(`Pinned fact ${id} for ${scopeTitle(fact.project)}.`);
}

function forgetFact(id) {
  if (!id) throw new Error("give the id of the fact to forget");
  const scope = options.everywhere ? EVERYWHERE : projectOf(process.cwd());
  console.log(forget(redis, scope, id) ? `Forgot fact ${id} for ${scopeTitle(scope)}.` : `No fact ${id} pinned for ${scopeTitle(scope)}.`);
}

function listPinned() {
  for (const { scope, pinned } of pinnedByScope(redis, projectOf(process.cwd()))) {
    console.log(scopeTitle(scope));
    for (const fact of pinned) {
      console.log(`${pinnedLine(fact)}${fact.expires_at ? ` (expires ${fact.expires_at.slice(0, 10)})` : ""}`);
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
  return log;
}

function clip(text, limit) {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n[${text.length - limit} more characters; select substr(content, ${limit + 1}) to read on]`;
}
