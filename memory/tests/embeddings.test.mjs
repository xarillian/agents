import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { claude } from "../harnesses/claude.mjs";
import { chorusEmbedder, embedNewText, GEMMA } from "../embeddings.mjs";
import { ingest } from "../ingest.mjs";
import { searchWords } from "../recall.mjs";
import { claudeSaid as said, emptyLog, jsonl, scratch } from "./support.mjs";

/** Places text along hand-picked concept axes, so tests can say which texts mean the same thing. */
const CONCEPTS = [["coffee", "latte", "espresso"], ["tunnel", "port"], ["deploy", "release", "ship"]];

function conceptEmbedder(name = "concepts") {
  const embedded = [];
  const vector = (text) => {
    const v = Float32Array.from(CONCEPTS, (words) => (words.some((word) => text.toLowerCase().includes(word)) ? 1 : 0));
    const norm = Math.hypot(...v) || 1;
    return v.map((x) => x / norm);
  };
  return {
    name,
    embedded,
    queries: (texts) => texts.map(vector),
    documents: (texts) => {
      embedded.push(...texts);
      return texts.map(vector);
    },
  };
}

function sessionIn(log, sessionId, cwd, ...records) {
  ingest(log, claude, { sessionId, transcript: jsonl(join(scratch(), `${sessionId}.jsonl`), records), cwd });
}

function toolUse(text) {
  return said("assistant", [{ type: "tool_use", id: "call-1", name: "Bash", input: { command: text } }]);
}

test("finds an event by meaning when it shares no word with the question", () => {
  const log = emptyLog();
  const here = scratch();
  sessionIn(log, "s1", here, said("user", "ordered a latte at Blue Bottle"), said("user", "the tunnel listens on 8443"));
  const embedder = conceptEmbedder();
  embedNewText(log, embedder);

  const { events } = searchWords(log, { words: "where do I get espresso", project: here, limit: 1, embedder });

  assert.deepEqual(events.map((event) => event.snippet), ["ordered a latte at Blue Bottle"]);
});

test("ranking by meaning alone keeps incidental keyword hits from burying the match", () => {
  const log = emptyLog();
  const here = scratch();
  sessionIn(log, "s1", here, said("user", "find the receipt for the meeting"), said("user", "the receipt printer jammed"), said("user", "ordered a latte"));
  const embedder = conceptEmbedder();
  embedNewText(log, embedder);

  const fused = searchWords(log, { words: "find my espresso receipt", project: here, limit: 1, embedder });
  const meaning = searchWords(log, { words: "find my espresso receipt", project: here, limit: 1, embedder, byKeyword: false });

  assert.notEqual(fused.events[0].snippet, "ordered a latte");
  assert.equal(meaning.events[0].snippet, "ordered a latte");
});

test("a fact shows only when it matches as well as the events do", () => {
  const log = emptyLog();
  const here = scratch();
  sessionIn(log, "s1", here, said("user", "the tunnel listens on 8443"), said("user", "the moles dig under the shed"));
  log.prepare("INSERT INTO facts (project, fact) VALUES ('everywhere', 'the release goes out on friday')").run();

  const { facts, events } = searchWords(log, { words: "which port does the tunnel use", project: here, limit: 1, embedder: null });

  assert.deepEqual(facts, []);
  assert.deepEqual(events.map((event) => event.snippet), ["the [tunnel] listens on 8443"]);
});

test("without an embedder, any word of the question can match", () => {
  const log = emptyLog();
  const here = scratch();
  sessionIn(log, "s1", here, said("user", "the tunnel listens on 8443"), said("user", "moles dig under the shed"));

  const { events } = searchWords(log, { words: "which tunnel do moles use", project: here, limit: 10, embedder: null });

  assert.equal(events.length, 2);
});

test("embeds prose events and facts once, leaving tool calls to keyword search", () => {
  const log = emptyLog();
  sessionIn(log, "s1", scratch(), said("user", "ship it on friday"), toolUse("git push origin release"));
  log.prepare("INSERT INTO facts (project, fact) VALUES ('everywhere', 'releases go out on friday')").run();
  const embedder = conceptEmbedder();

  embedNewText(log, embedder);
  embedNewText(log, embedder);

  assert.deepEqual(embedder.embedded, ["ship it on friday", "releases go out on friday"]);
});

test("re-embeds everything when the model changes", () => {
  const log = emptyLog();
  sessionIn(log, "s1", scratch(), said("user", "ship it on friday"));
  embedNewText(log, conceptEmbedder("old"));
  const replacement = conceptEmbedder("new");

  embedNewText(log, replacement);

  assert.deepEqual(replacement.embedded, ["ship it on friday"]);
  assert.deepEqual(log.prepare("SELECT DISTINCT model FROM event_vectors").all().map(({ model }) => model), ["new"]);
});

test("chorus-embed returns one unit vector per text, in order", { skip: !existsSync(GEMMA.file) && "embedding model not downloaded" }, () => {
  const embedder = chorusEmbedder();

  const [coffee, latte, tunnel] = embedder.documents(["a cup of coffee", "ordered a latte", "the tunnel listens on 8443"]);
  const [question] = embedder.queries(["where do I get espresso?"]);
  const similarity = (a, b) => a.reduce((sum, x, i) => sum + x * b[i], 0);

  assert.ok(Math.abs(Math.hypot(...coffee) - 1) < 1e-3);
  assert.ok(similarity(question, latte) > similarity(question, tunnel));
  assert.ok(similarity(question, coffee) > similarity(question, tunnel));
});
