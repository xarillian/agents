import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { antigravity } from "../harnesses/antigravity.mjs";
import { claude } from "../harnesses/claude.mjs";
import { pi } from "../harnesses/pi.mjs";
import { ingest } from "../ingest.mjs";
import { search } from "../recall.mjs";
import { at, claudeSaid, contents, emptyLog, fakeToken, jsonl, jsonlText, scratch } from "./support.mjs";

const claudeTurn = [
  { type: "custom-title", customTitle: "Tunnel setup" },
  claudeSaid("user", "which port does the tunnel use?"),
  claudeSaid("assistant", [{ type: "thinking", thinking: "" }, { type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "just tunnel" } }]),
  claudeSaid("user", [{ type: "tool_result", tool_use_id: "toolu_1", content: [{ type: "text", text: "listening on 8443" }, { type: "image" }] }]),
  claudeSaid("assistant", [{ type: "text", text: "The tunnel listens on 8443." }]),
];

test("a Claude Code transcript becomes the session's events, and a tool result knows which tool spoke", () => {
  const log = emptyLog();
  const cwd = scratch();
  const transcript = jsonl(join(scratch(), "s1.jsonl"), claudeTurn);

  ingest(log, claude, { sessionId: "s1", transcript, cwd });

  assert.deepEqual(contents(log, "s1"), [
    { kind: "user", tool: null, content: "which port does the tunnel use?" },
    { kind: "tool_call", tool: "Bash", content: '{"command":"just tunnel"}' },
    { kind: "tool_result", tool: "Bash", content: "listening on 8443" },
    { kind: "assistant", tool: null, content: "The tunnel listens on 8443." },
  ]);
  assert.deepEqual({ ...log.prepare("SELECT harness, project, cwd, started_at FROM sessions WHERE id = 's1'").get() }, {
    harness: "claude", project: cwd, cwd, started_at: at,
  });
});

test("in Code Mode only the script and its result are logged, not the virtual copies of the calls it made", () => {
  const log = emptyLog();
  const transcript = jsonl(join(scratch(), "s1.jsonl"), [
    claudeSaid("assistant", [{ type: "tool_use", id: "toolu_1", name: "REPL", input: { code: "await $`just tunnel`" } }]),
    claudeSaid("assistant", [{ type: "tool_use", id: "repl_1", name: "Bash", input: { command: "just tunnel" } }], { isVirtual: true }),
    claudeSaid("user", [{ type: "tool_result", tool_use_id: "repl_1", content: "" }], { isVirtual: true, toolUseResult: { stdout: "listening on 8443" } }),
    claudeSaid("user", [{ type: "tool_result", tool_use_id: "toolu_1", content: "listening on 8443" }]),
  ]);

  ingest(log, claude, { sessionId: "s1", transcript, cwd: scratch() });

  assert.deepEqual(contents(log, "s1"), [
    { kind: "tool_call", tool: "REPL", content: '{"code":"await $`just tunnel`"}' },
    { kind: "tool_result", tool: "REPL", content: "listening on 8443" },
  ]);
});

test("a secret a tool printed is masked before it is logged, so no search can find it", () => {
  const log = emptyLog();
  const token = fakeToken();
  const transcript = jsonl(join(scratch(), "s1.jsonl"), [
    claudeSaid("user", [{ type: "tool_result", tool_use_id: "toolu_1", content: `GITHUB_TOKEN=${token}\nPORT=8443` }]),
  ]);

  ingest(log, claude, { sessionId: "s1", transcript, cwd: scratch() });

  assert.deepEqual(contents(log, "s1").map((event) => event.content), ["GITHUB_TOKEN=[masked: github-pat]\nPORT=8443"]);
  assert.deepEqual(search(log, { query: `"${token}"`, project: null, limit: 10 }), []);
});

test("ingesting a transcript that has grown adds only what is new", () => {
  const log = emptyLog();
  const session = { sessionId: "s1", transcript: jsonl(join(scratch(), "s1.jsonl"), claudeTurn.slice(0, 3)), cwd: scratch() };
  ingest(log, claude, session);

  appendFileSync(session.transcript, jsonlText(claudeTurn.slice(3)));
  ingest(log, claude, session);
  ingest(log, claude, session);

  assert.deepEqual(contents(log, "s1").map((event) => event.kind), ["user", "tool_call", "tool_result", "assistant"]);
  assert.equal(contents(log, "s1")[2].tool, "Bash");
});

test("a line the harness is still writing waits for the next ingest", () => {
  const log = emptyLog();
  const session = { sessionId: "s1", transcript: jsonl(join(scratch(), "s1.jsonl"), claudeTurn.slice(0, 2)), cwd: scratch() };
  const line = JSON.stringify(claudeSaid("user", "and the host?"));

  appendFileSync(session.transcript, line.slice(0, 20));
  ingest(log, claude, session);
  assert.equal(contents(log, "s1").length, 1);

  appendFileSync(session.transcript, line.slice(20) + "\n");
  ingest(log, claude, session);
  assert.equal(contents(log, "s1").at(-1).content, "and the host?");
});

test("a compaction summary restates logged events, so it is not logged again", () => {
  const log = emptyLog();
  const transcript = jsonl(join(scratch(), "s1.jsonl"), [
    claudeSaid("user", "which port does the tunnel use?"),
    claudeSaid("user", "Summary: the user asked about the tunnel port.", { isCompactSummary: true }),
  ]);

  ingest(log, claude, { sessionId: "s1", transcript, cwd: scratch() });

  assert.deepEqual(contents(log, "s1").map((event) => event.content), ["which port does the tunnel use?"]);
});

test("a built-in subagent's transcript becomes a child session of the one that started it", () => {
  const log = emptyLog();
  const dir = scratch();
  const transcript = jsonl(join(dir, "s1.jsonl"), claudeTurn);
  jsonl(join(dir, "s1", "subagents", "agent-a1.jsonl"), [claudeSaid("user", "Review only src/x.rs.", { isSidechain: true })]);

  ingest(log, claude, { sessionId: "s1", transcript, cwd: scratch() });

  assert.equal(log.prepare("SELECT parent_session_id FROM sessions WHERE id = 's1/agent-a1'").get().parent_session_id, "s1");
  assert.deepEqual(contents(log, "s1/agent-a1"), [{ kind: "user", tool: null, content: "Review only src/x.rs." }]);
});

test("a pi session file becomes events, without its system prompt or compaction summaries", () => {
  const log = emptyLog();
  const entry = (message) => ({ type: "message", id: "a1", parentId: null, timestamp: at, message });
  const transcript = jsonl(join(scratch(), "2026_p1.jsonl"), [
    { type: "session", version: 3, id: "p1", timestamp: at, cwd: "/project" },
    entry({ role: "system", content: "", sections: { preamble: "You are an expert coding assistant." } }),
    entry({ role: "user", content: "which port does the tunnel use?" }),
    entry({ role: "assistant", content: [
      { type: "thinking", thinking: "Check the justfile." },
      { type: "toolCall", id: "call_1", name: "bash", arguments: { command: "just tunnel" } },
    ] }),
    entry({ role: "toolResult", toolCallId: "call_1", toolName: "bash", content: [{ type: "text", text: "listening on 8443" }], isError: false }),
    { type: "compaction", id: "c1", parentId: "a1", timestamp: at, summary: "The user asked about the tunnel port.", firstKeptEntryId: "a1" },
    entry({ role: "assistant", content: [{ type: "text", text: "The tunnel listens on 8443." }] }),
  ]);

  ingest(log, pi, { sessionId: "p1", transcript, cwd: scratch() });

  assert.deepEqual(contents(log, "p1"), [
    { kind: "user", tool: null, content: "which port does the tunnel use?" },
    { kind: "thinking", tool: null, content: "Check the justfile." },
    { kind: "tool_call", tool: "bash", content: '{"command":"just tunnel"}' },
    { kind: "tool_result", tool: "bash", content: "listening on 8443" },
    { kind: "assistant", tool: null, content: "The tunnel listens on 8443." },
  ]);
});

const antigravitySteps = [
  { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", created_at: at, content: "<USER_REQUEST>\nwhich port does the tunnel use?\n</USER_REQUEST>" },
  { step_index: 1, source: "SYSTEM_SDK", type: "SYSTEM_MESSAGE", status: "DONE", created_at: at, content: "<SYSTEM_MESSAGE>\nThe following system message was injected by a SessionStart hook\n</SYSTEM_MESSAGE>" },
  { step_index: 2, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: at, content: "I will search for the port.", tool_calls: [{ name: "grep_search", args: { Query: "tunnel" } }, { name: "read_file", args: { Path: "justfile" } }] },
  { step_index: 3, source: "MODEL", type: "GENERIC", status: "DONE", created_at: at, content: "justfile: tunnel port 8443" },
  { step_index: 4, source: "MODEL", type: "GENERIC", status: "DONE", created_at: at, content: "tunnel:\n  ssh -L 8443" },
  { step_index: 5, source: "SYSTEM", type: "ERROR_MESSAGE", status: "DONE", created_at: at, content: null },
];

test("an Antigravity transcript becomes events, each result named by the call that asked for it and the system's steps left out", () => {
  const log = emptyLog();
  const transcript = jsonl(join(scratch(), "transcript.jsonl"), antigravitySteps);

  ingest(log, antigravity, { sessionId: "g1", transcript, cwd: scratch() });

  assert.deepEqual(contents(log, "g1"), [
    { kind: "user", tool: null, content: "<USER_REQUEST>\nwhich port does the tunnel use?\n</USER_REQUEST>" },
    { kind: "assistant", tool: null, content: "I will search for the port." },
    { kind: "tool_call", tool: "grep_search", content: '{"Query":"tunnel"}' },
    { kind: "tool_call", tool: "read_file", content: '{"Path":"justfile"}' },
    { kind: "tool_result", tool: "grep_search", content: "justfile: tunnel port 8443" },
    { kind: "tool_result", tool: "read_file", content: "tunnel:\n  ssh -L 8443" },
  ]);
});

test("Antigravity's unclipped transcript is the one logged when it exists", () => {
  const log = emptyLog();
  const dir = scratch();
  const clipped = jsonl(join(dir, "transcript.jsonl"), [{ ...antigravitySteps[3], content: "justfile: tunn" }]);
  jsonl(join(dir, "transcript_full.jsonl"), [antigravitySteps[3]]);

  ingest(log, antigravity, { sessionId: "g1", transcript: clipped, cwd: scratch() });

  assert.deepEqual(contents(log, "g1").map((event) => event.content), ["justfile: tunnel port 8443"]);
});

test("an Antigravity hook payload names the conversation, its transcript under the home directory, and its workspace", () => {
  const payload = {
    hookEventName: "Stop", conversationId: "g1", cwd: "", workspacePaths: ["/workspace/project"],
    transcriptPath: "~/.gemini/antigravity-cli/brain/g1/.system_generated/logs/transcript.jsonl",
  };

  const session = antigravity.fromHook(payload);

  assert.equal(session.sessionId, "g1");
  assert.equal(session.cwd, "/workspace/project");
  assert.match(session.transcript, /^\/.+\/\.gemini\/antigravity-cli\/brain\/g1\//);
  assert.equal(antigravity.quietReply(payload), '{"decision":"allow"}');
});
