import { globSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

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
  const subagents = join(dirname(transcript), sessionId, "subagents");
  return [
    { file: transcript, sessionId },
    ...transcriptsIn(subagents).map((file) => ({
      file,
      sessionId: `${sessionId}/${basename(file, ".jsonl")}`,
      parentSessionId: sessionId,
    })),
  ];
}

function transcriptsIn(dir) {
  try {
    return readdirSync(dir).filter((entry) => entry.endsWith(".jsonl")).map((entry) => join(dir, entry));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

/**
 * The transcript also holds the harness's own bookkeeping, and after a compaction a summary of
 * events already logged; only what was said and done is an event.
 */
function events(record, { toolOf }) {
  if (record.type !== "user" && record.type !== "assistant") return [];
  if (record.isCompactSummary) return [];
  const { role, content } = record.message ?? {};
  const blocks = typeof content === "string" ? [{ type: "text", text: content }] : (content ?? []);
  return blocks.flatMap((block) => eventOf(block, role, toolOf)).map((event) => ({ ...event, at: record.timestamp }));
}

function eventOf(block, role, toolOf) {
  switch (block.type) {
    case "text":
      return block.text ? [{ kind: role, content: block.text }] : [];
    case "thinking":
      return block.thinking ? [{ kind: "thinking", content: block.thinking }] : [];
    case "tool_use":
      return [{ kind: "tool_call", tool: block.name, callId: block.id, content: JSON.stringify(block.input) }];
    case "tool_result":
      return [{ kind: "tool_result", tool: toolOf(block.tool_use_id), callId: block.tool_use_id, content: textOf(block.content) }];
    default:
      return [];
  }
}

function textOf(content) {
  if (typeof content === "string") return content;
  return (content ?? []).flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
}

function sessionStartReply(context) {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: context } });
}

export const claude = { name, fromHook, current, sources, events, sessionStartReply, quietReply: () => "" };
