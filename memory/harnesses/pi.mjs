import { textEvent, textOf } from "./blocks.mjs";

const name = "pi";

/** Pi invokes `memory` via its `memory` extension using the same payload shape as Claude hooks. */
function fromHook(payload) {
  return { sessionId: payload.session_id, transcript: payload.transcript_path, cwd: payload.cwd };
}

function current(env) {
  if (!env.PI_SESSION_ID || !env.PI_SESSION_FILE) return null;
  return { sessionId: env.PI_SESSION_ID, transcript: env.PI_SESSION_FILE };
}

function sources(transcript, sessionId) {
  return [{ file: transcript, sessionId }];
}

/** Ignore non-message records (system prompt, compaction summaries) so we don't duplicate already-logged context. */
function events(record) {
  if (record.type !== "message") return [];
  return eventsOf(record.message).map((event) => ({ ...event, at: record.timestamp }));
}

function eventsOf(message) {
  switch (message.role) {
    case "user":
      return textEvent("user", textOf(message.content));
    case "assistant":
      return message.content.flatMap(assistantEvent);
    case "toolResult":
      return [{ kind: "tool_result", tool: message.toolName, callId: message.toolCallId, content: textOf(message.content) }];
    default:
      return [];
  }
}

function assistantEvent(block) {
  switch (block.type) {
    case "text":
      return textEvent("assistant", block.text);
    case "thinking":
      return textEvent("thinking", block.thinking);
    case "toolCall":
      return [{ kind: "tool_call", tool: block.name, callId: block.id, content: JSON.stringify(block.arguments) }];
    default:
      return [];
  }
}

function title(records) {
  for (let i = records.length - 1; i >= 0; i--) {
    const record = records[i];
    if (record.type === "session_info" && typeof record.name === "string" && record.name.trim()) {
      return record.name.trim();
    }
  }
  return null;
}

export const pi = { name, fromHook, current, sources, events, title, sessionStartReply: (context) => context, quietReply: () => "" };
