import { globSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { textEvent, textOf } from "./blocks.mjs";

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

function sources(transcript, sessionId) {
  const subagents = globSync(join(dirname(transcript), sessionId, "subagents", "*.jsonl"));
  return [
    { file: transcript, sessionId },
    ...subagents.map((file) => ({ file, sessionId: `${sessionId}/${basename(file, ".jsonl")}`, parentSessionId: sessionId })),
  ];
}

/**
 * Skip bookkeeping entries, compaction summaries (which restate already-logged events),
 * and Code Mode `isVirtual` tool entries (whose code and output already appear on the enclosing script call).
 */
function events(record) {
  if (record.type === "attachment") return queuedPrompt(record);
  if (record.type !== "user" && record.type !== "assistant") return [];
  if (record.isCompactSummary || record.isVirtual) return [];
  const { role, content } = record.message ?? {};
  const blocks = typeof content === "string" ? [{ type: "text", text: content }] : (content ?? []);
  const spoken = record.isMeta ? harnessSaid : (text) => textEvent(role, text);
  return blocks.flatMap((block) => eventOf(block, spoken)).map((event) => ({ ...event, at: record.timestamp }));
}

/** `isMeta` records speak in the user's role but come from the harness: a loaded skill's instructions, or its own notes. */
function harnessSaid(text) {
  const skillDirectory = text.match(/^Base directory for this skill: (.+)/)?.[1];
  return skillDirectory ? [{ kind: "skill", tool: basename(skillDirectory), content: text }] : textEvent("harness", text);
}

/**
 * A message the user types while the agent is mid-turn is saved as a `queued_command` attachment, not a user record.
 * Queued commands from peers, subagent hand-backs and task notifications aren't the user.
 */
function queuedPrompt(record) {
  const { type, origin, prompt } = record.attachment ?? {};
  if (type !== "queued_command" || origin?.kind !== "human") return [];
  return textEvent("user", textOf(prompt)).map((event) => ({ ...event, at: record.timestamp }));
}

function eventOf(block, spoken) {
  switch (block.type) {
    case "text":
      return spoken(block.text);
    case "thinking":
      return textEvent("thinking", block.thinking);
    case "tool_use":
      return [{ kind: "tool_call", tool: block.name, callId: block.id, content: JSON.stringify(block.input) }];
    case "tool_result":
      return [{ kind: "tool_result", callId: block.tool_use_id, content: textOf(block.content) }];
    default:
      return [];
  }
}

function title(records) {
  for (let i = records.length - 1; i >= 0; i--) {
    const record = records[i];
    if (record.type === "custom-title" && typeof record.customTitle === "string" && record.customTitle.trim()) {
      return record.customTitle.trim();
    }
  }
  return null;
}

function sessionStartReply(context) {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: context } });
}

export const claude = { name, fromHook, current, sources, events, title, sessionStartReply, quietReply: () => "" };
