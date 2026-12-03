import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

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

/** Any step that is not the user's, the model's, or a history marker is a tool reporting back. */
function events(record) {
  return eventsOf(record).map((event) => ({ ...event, at: record.created_at }));
}

function eventsOf(record) {
  switch (record.type) {
    case "CONVERSATION_HISTORY":
      return [];
    case "USER_INPUT":
      return said("user", record.content);
    case "PLANNER_RESPONSE":
      return [
        ...said("thinking", record.thinking),
        ...said("assistant", record.content),
        ...(record.tool_calls ?? []).map((call) => ({ kind: "tool_call", tool: call.name, content: JSON.stringify(call.args) })),
      ];
    default:
      return record.content ? [{ kind: "tool_result", tool: record.type, content: record.content }] : [];
  }
}

function said(kind, content) {
  return content ? [{ kind, content }] : [];
}

function sessionStartReply(context) {
  return JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: context } }] });
}

/** Every Antigravity hook must answer with a JSON object, and a Stop hook with its decision. */
function quietReply(payload) {
  return payload.hookEventName === "Stop" ? '{"decision":"allow"}' : "{}";
}

export const antigravity = { name, fromHook, current, sources, events, sessionStartReply, quietReply };
