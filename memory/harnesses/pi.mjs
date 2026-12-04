import { said, textOf } from "./blocks.mjs";

const name = "pi";

/** Pi has no hooks; its `memory` package sends this shape itself. */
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

/**
 * System messages restate the prompt and every tool declaration, and compaction entries
 * summarise events already logged; only what was said and done is an event.
 */
function events(record) {
  if (record.type !== "message") return [];
  return eventsOf(record.message).map((event) => ({ ...event, at: record.timestamp }));
}

function eventsOf(message) {
  switch (message.role) {
    case "user":
      return said("user", textOf(message.content));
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
      return said("assistant", block.text);
    case "thinking":
      return said("thinking", block.thinking);
    case "toolCall":
      return [{ kind: "tool_call", tool: block.name, callId: block.id, content: JSON.stringify(block.arguments) }];
    default:
      return [];
  }
}

export const pi = { name, fromHook, current, sources, events, sessionStartReply: (context) => context, quietReply: () => "" };
