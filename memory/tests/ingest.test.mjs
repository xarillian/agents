import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { antigravity } from "../harnesses/antigravity.mjs";
import { claude } from "../harnesses/claude.mjs";
import { pi } from "../harnesses/pi.mjs";
import { ingest } from "../ingest.mjs";
import { at, claudeSaid, contents, emptyLog, fakeToken, jsonl, jsonlText, scratch } from "./support.mjs";

const claudeTurn = [
  { type: "custom-title", customTitle: "Tunnel setup" },
  claudeSaid("user", "which port does the tunnel use?"),
  claudeSaid("assistant", [{ type: "thinking", thinking: "" }, { type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "just tunnel" } }]),
  claudeSaid("user", [{ type: "tool_result", tool_use_id: "toolu_1", content: [{ type: "text", text: "listening on 8443" }, { type: "image" }] }]),
  claudeSaid("assistant", [{ type: "text", text: "The tunnel listens on 8443." }]),
];

test("ingests Claude Code transcript events and links tool results to tool calls", () => {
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
  assert.deepEqual({ ...log.prepare("SELECT harness, project, cwd, title, started_at FROM sessions WHERE id = 's1'").get() }, {
    harness: "claude", project: cwd, cwd, title: "Tunnel setup", started_at: at,
  });
});

test("captures and updates session titles across Claude, pi, and Antigravity while masking secrets", () => {
  const log = emptyLog();
  const dir = scratch();
  const token = fakeToken();

  const claudeTranscript = jsonl(join(dir, "c1.jsonl"), [
    claudeSaid("user", "hello"),
    { type: "custom-title", customTitle: `Old ${token}` },
    { type: "custom-title", customTitle: `Debug ${token}` },
  ]);
  ingest(log, claude, { sessionId: "c1", transcript: claudeTranscript, cwd: dir });
  assert.equal(log.prepare("SELECT title FROM sessions WHERE id = 'c1'").get().title, "Debug [masked: github-pat]");

  const piTranscript = jsonl(join(dir, "p1.jsonl"), [
    { type: "session", version: 3, id: "p1", timestamp: at, cwd: dir },
    { type: "session_info", id: "si1", parentId: null, timestamp: at, name: "Refactor memory" },
    { type: "message", id: "m1", parentId: "si1", timestamp: at, message: { role: "user", content: "hi" } },
  ]);
  ingest(log, pi, { sessionId: "p1", transcript: piTranscript, cwd: dir });
  assert.equal(log.prepare("SELECT title FROM sessions WHERE id = 'p1'").get().title, "Refactor memory");

  const agyBase = join(dir, "ag");
  const agyTranscript = jsonl(join(agyBase, "brain", "g1", ".system_generated", "logs", "transcript.jsonl"), [antigravitySteps[0]]);
  mkdirSync(join(agyBase, "annotations"), { recursive: true });
  writeFileSync(join(agyBase, "annotations", "g1.pbtxt"), 'title: "Antigravity \\"Title\\""\n');
  ingest(log, antigravity, { sessionId: "g1", transcript: agyTranscript, cwd: dir });
  assert.equal(log.prepare("SELECT title FROM sessions WHERE id = 'g1'").get().title, 'Antigravity "Title"');
});

test("skips virtual sub-calls in Code Mode so only the enclosing script call and result are logged", () => {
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

test("logs a skill's instructions as a skill use and the harness's own notes as the harness's, not the user's", () => {
  const log = emptyLog();
  const transcript = jsonl(join(scratch(), "s1.jsonl"), [
    claudeSaid("user", "write my standup"),
    claudeSaid("user", [{ type: "text", text: "Base directory for this skill: /home/mole/.claude/skills/standup\n\n# Standup" }], { isMeta: true }),
    claudeSaid("user", "<local-command-caveat>The command below was run by the user.</local-command-caveat>", { isMeta: true }),
  ]);

  ingest(log, claude, { sessionId: "s1", transcript, cwd: scratch() });

  assert.deepEqual(contents(log, "s1"), [
    { kind: "user", tool: null, content: "write my standup" },
    { kind: "skill", tool: "standup", content: "Base directory for this skill: /home/mole/.claude/skills/standup\n\n# Standup" },
    { kind: "harness", tool: null, content: "<local-command-caveat>The command below was run by the user.</local-command-caveat>" },
  ]);
});

test("logs a message the user typed mid-turn as a user event, but not queued messages from anyone else", () => {
  const log = emptyLog();
  const queued = (prompt, origin) => ({ type: "attachment", timestamp: at, attachment: { type: "queued_command", prompt, commandMode: "prompt", origin } });
  const transcript = jsonl(join(scratch(), "s1.jsonl"), [
    claudeSaid("user", "which port does the tunnel use?"),
    queued("check the firewall too", { kind: "human" }),
    queued("[Subagent hand-back] port 8443", { kind: "peer", name: "web-fetch" }),
    queued("<task-notification>build done</task-notification>", { kind: "task-notification" }),
    { type: "attachment", timestamp: at, attachment: { type: "date", date: "2026-12-03" } },
    claudeSaid("assistant", [{ type: "text", text: "8443, and the firewall allows it." }]),
  ]);

  ingest(log, claude, { sessionId: "s1", transcript, cwd: scratch() });

  assert.deepEqual(contents(log, "s1"), [
    { kind: "user", tool: null, content: "which port does the tunnel use?" },
    { kind: "user", tool: null, content: "check the firewall too" },
    { kind: "assistant", tool: null, content: "8443, and the firewall allows it." },
  ]);
});

test("masks secrets in tool results before indexing", () => {
  const log = emptyLog();
  const token = fakeToken();
  const transcript = jsonl(join(scratch(), "s1.jsonl"), [
    claudeSaid("user", [{ type: "tool_result", tool_use_id: "toolu_1", content: `GITHUB_TOKEN=${token}\nPORT=8443` }]),
  ]);

  ingest(log, claude, { sessionId: "s1", transcript, cwd: scratch() });

  assert.deepEqual(contents(log, "s1").map((event) => event.content), ["GITHUB_TOKEN=[masked: github-pat]\nPORT=8443"]);
  assert.deepEqual(log.prepare("SELECT rowid FROM events_fts WHERE events_fts MATCH ?").all(`"${token}"`), []);
});

test("appends only new transcript lines on subsequent ingests", () => {
  const log = emptyLog();
  const session = { sessionId: "s1", transcript: jsonl(join(scratch(), "s1.jsonl"), claudeTurn.slice(0, 3)), cwd: scratch() };
  ingest(log, claude, session);

  appendFileSync(session.transcript, jsonlText(claudeTurn.slice(3)));
  ingest(log, claude, session);
  ingest(log, claude, session);

  assert.deepEqual(contents(log, "s1").map((event) => event.kind), ["user", "tool_call", "tool_result", "assistant"]);
  assert.equal(contents(log, "s1")[2].tool, "Bash");
});

test("defers an incomplete trailing line until a newline arrives", () => {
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

test("skips compaction summary records", () => {
  const log = emptyLog();
  const transcript = jsonl(join(scratch(), "s1.jsonl"), [
    claudeSaid("user", "which port does the tunnel use?"),
    claudeSaid("user", "Summary: the user asked about the tunnel port.", { isCompactSummary: true }),
  ]);

  ingest(log, claude, { sessionId: "s1", transcript, cwd: scratch() });

  assert.deepEqual(contents(log, "s1").map((event) => event.content), ["which port does the tunnel use?"]);
});

test("ingests subagent transcripts as child sessions", () => {
  const log = emptyLog();
  const dir = scratch();
  const transcript = jsonl(join(dir, "s1.jsonl"), claudeTurn);
  jsonl(join(dir, "s1", "subagents", "agent-a1.jsonl"), [claudeSaid("user", "Review only src/x.rs.", { isSidechain: true })]);

  ingest(log, claude, { sessionId: "s1", transcript, cwd: scratch() });

  assert.equal(log.prepare("SELECT parent_session_id FROM sessions WHERE id = 's1/agent-a1'").get().parent_session_id, "s1");
  assert.deepEqual(contents(log, "s1/agent-a1"), [{ kind: "user", tool: null, content: "Review only src/x.rs." }]);
});

test("ingests pi session events while skipping system prompts and compactions", () => {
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

test("ingests Antigravity events, links tool results by step index, and drops system steps", () => {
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

test("prefers transcript_full.jsonl over transcript.jsonl for Antigravity when present", () => {
  const log = emptyLog();
  const dir = scratch();
  const clipped = jsonl(join(dir, "transcript.jsonl"), [{ ...antigravitySteps[3], content: "justfile: tunn" }]);
  jsonl(join(dir, "transcript_full.jsonl"), [antigravitySteps[3]]);

  ingest(log, antigravity, { sessionId: "g1", transcript: clipped, cwd: scratch() });

  assert.deepEqual(contents(log, "g1").map((event) => event.content), ["justfile: tunnel port 8443"]);
});

test("keeps an Antigravity session on transcript.jsonl once logged from it, so a later transcript_full.jsonl logs nothing twice", () => {
  const log = emptyLog();
  const dir = scratch();
  const session = { sessionId: "g1", transcript: jsonl(join(dir, "transcript.jsonl"), antigravitySteps.slice(0, 1)), cwd: scratch() };
  ingest(log, antigravity, session);

  jsonl(join(dir, "transcript_full.jsonl"), antigravitySteps);
  appendFileSync(session.transcript, jsonlText(antigravitySteps.slice(1)));
  ingest(log, antigravity, session);

  assert.deepEqual(contents(log, "g1").map((event) => event.kind), ["user", "assistant", "tool_call", "tool_call", "tool_result", "tool_result"]);
});

test("parses Antigravity hook payloads and emits allow decision for Stop hooks", () => {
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
