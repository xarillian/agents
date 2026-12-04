import { globSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { said, textOf } from "./blocks.mjs";

const name = "claude";

function fromHook(payload) {
  return { sessionId: payload.session_id, transcript: payload.transcript_path, cwd: payload.cwd };
}

function current(env) {
  const sessionId = env.CLAUDE_CODE_SESSION_ID;
  if (!sessionId) return null;
  const [transcript] = globSync(join(homedir(), ".claude", "projects", "*", `${sessionId}.jsonl`));
  return transcript ? { sessionId, transcript } : null;
}

/** A session's built-in subagents write beside it, one transcript each. */
function sources(transcript, sessionId) {
  const subagents = globSync(join(dirname(transcript), sessionId, "subagents", "*.jsonl"));
  return [
    { file: transcript, sessionId },
    ...subagents.map((file) => ({ file, sessionId: `${sessionId}/${basename(file, ".jsonl")}`, parentSessionId: sessionId })),
  ];
}

/**
 * The transcript also holds the harness's own bookkeeping, after a compaction a summary of
 * events already logged, and in Code Mode a virtual copy of each call a script made, whose
 * command is in the script and whose output is in the script's result; only what was said
 * and done is an event.
 */
function events(record) {
  if (record.type !== "user" && record.type !== "assistant") return [];
  if (record.isCompactSummary || record.isVirtual) return [];
  const { role, content } = record.message ?? {};
  const blocks = typeof content === "string" ? [{ type: "text", text: content }] : (content ?? []);
  return blocks.flatMap((block) => eventOf(block, role)).map((event) => ({ ...event, at: record.timestamp }));
}

function eventOf(block, role) {
  switch (block.type) {
    case "text":
      return said(role, block.text);
    case "thinking":
      return said("thinking", block.thinking);
    case "tool_use":
      return [{ kind: "tool_call", tool: block.name, callId: block.id, content: JSON.stringify(block.input) }];
    case "tool_result":
      return [{ kind: "tool_result", callId: block.tool_use_id, content: textOf(block.content) }];
    default:
      return [];
  }
}

function sessionStartReply(context) {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: context } });
}

export const claude = { name, fromHook, current, sources, events, sessionStartReply, quietReply: () => "" };
