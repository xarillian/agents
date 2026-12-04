import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { textEvent } from "./blocks.mjs";

const name = "antigravity";

function fromHook(payload) {
  return {
    sessionId: payload.conversationId,
    transcript: payload.transcriptPath.replace(/^~(?=\/)/, homedir()),
    cwd: payload.cwd || payload.workspacePaths?.[0] || homedir(),
  };
}

/** Antigravity does not expose the current conversation ID to commands it runs. */
function current() {
  return null;
}

/**
 * Prefer `transcript_full.jsonl` when present because `transcript.jsonl` truncates long content,
 * unless the session was already logged from the truncated one: switching would log its events twice.
 */
function sources(transcript, sessionId, logged) {
  const full = join(dirname(transcript), "transcript_full.jsonl");
  return [{ file: existsSync(full) && !logged(transcript) ? full : transcript, sessionId }];
}

/** Drop system-injected steps (hook output, reminders, history markers) to avoid re-logging prompts/context. */
function events(record) {
  if (record.source !== "USER_EXPLICIT" && record.source !== "MODEL") return [];
  return eventsOf(record).map((event) => ({ ...event, at: record.created_at }));
}

/**
 * Tool results lack a tool name or call ID, but Antigravity emits them at `step_index`
 * immediately following the `PLANNER_RESPONSE` that queued `tool_calls[0..N-1]`.
 */
function eventsOf(record) {
  switch (record.type) {
    case "USER_INPUT":
      return textEvent("user", record.content);
    case "PLANNER_RESPONSE":
      return [
        ...textEvent("thinking", record.thinking),
        ...textEvent("assistant", record.content),
        ...(record.tool_calls ?? []).map((call, index) => ({
          kind: "tool_call",
          tool: call.name,
          callId: String(record.step_index + 1 + index),
          content: JSON.stringify(call.args),
        })),
      ];
    default:
      return textEvent("tool_result", record.content).map((result) => ({ ...result, callId: String(record.step_index) }));
  }
}

function sessionStartReply(context) {
  return JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: context } }] });
}

/** Antigravity hooks require a JSON object response, and Stop hooks require a decision field. */
function quietReply(payload) {
  return payload.hookEventName === "Stop" ? '{"decision":"allow"}' : "{}";
}

function title(_records, source) {
  const appDataDir = source.file.match(/^(.+)\/brain\/[^/]+\//)?.[1];
  if (!appDataDir) return null;
  try {
    const raw = readFileSync(join(appDataDir, "annotations", `${source.sessionId}.pbtxt`), "utf8");
    const match = raw.match(/(?:^|\s)title\s*:\s*"((?:\\.|[^"\\])*)"/);
    if (!match) return null;
    const unescaped = match[1].replace(/\\([\\"'nrt])/g, (_, ch) => (
      ch === "n" ? "\n" : ch === "r" ? "\r" : ch === "t" ? "\t" : ch
    ));
    return unescaped.replace(/\s+/g, " ").trim() || null;
  } catch {
    return null;
  }
}

export const antigravity = { name, fromHook, current, sources, events, title, sessionStartReply, quietReply };
