import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { said } from "./blocks.mjs";

const name = "antigravity";

function fromHook(payload) {
  return {
    sessionId: payload.conversationId,
    transcript: payload.transcriptPath.replace(/^~(?=\/)/, homedir()),
    cwd: payload.cwd || payload.workspacePaths?.[0] || homedir(),
  };
}

/** Antigravity gives the commands it runs nothing that names their conversation. */
function current() {
  return null;
}

/** `transcript.jsonl` clips long content; the copy beside it, when written, does not. */
function sources(transcript, sessionId) {
  const full = join(dirname(transcript), "transcript_full.jsonl");
  return [{ file: existsSync(full) ? full : transcript, sessionId }];
}

/**
 * The system's steps restate hook output, reminders and history markers; only what was said and done is an event.
 * Any other step of the model's is a tool reporting back.
 */
function events(record) {
  if (record.source !== "USER_EXPLICIT" && record.source !== "MODEL") return [];
  return eventsOf(record).map((event) => ({ ...event, at: record.created_at }));
}

/**
 * A result does not name its tool or its call, but each call's result is the step right after the
 * results of the calls before it, so a step's index is the id that pairs them.
 */
function eventsOf(record) {
  switch (record.type) {
    case "USER_INPUT":
      return said("user", record.content);
    case "PLANNER_RESPONSE":
      return [
        ...said("thinking", record.thinking),
        ...said("assistant", record.content),
        ...(record.tool_calls ?? []).map((call, index) => ({
          kind: "tool_call",
          tool: call.name,
          callId: String(record.step_index + 1 + index),
          content: JSON.stringify(call.args),
        })),
      ];
    default:
      return said("tool_result", record.content).map((result) => ({ ...result, callId: String(record.step_index) }));
  }
}

function sessionStartReply(context) {
  return JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: context } }] });
}

/** Every Antigravity hook must answer with a JSON object, and a Stop hook with its decision. */
function quietReply(payload) {
  return payload.hookEventName === "Stop" ? '{"decision":"allow"}' : "{}";
}

export const antigravity = { name, fromHook, current, sources, events, sessionStartReply, quietReply };
