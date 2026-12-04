import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { EVERYWHERE, transaction } from "./log.mjs";

/**
 * EmbeddingGemma 2's text tower matched Qwen3-Embedding-0.6B at half the size, and beat nomic-embed-text v1.5,
 * when finding past events from questions that share no words with them.
 */
export const GEMMA = {
  file: join(homedir(), ".cache", "agents", "models", "embeddinggemma-2-Q8_0.gguf"),
  query: "task: search result | query: ",
  document: "title: none | text: ",
};

/** Tool calls and results stay keyword-only: they are mostly paths, IDs and output, where exact terms win. */
export const EMBEDDED_KINDS = ["user", "assistant", "thinking"];
export const CHUNK_CHARS = 2000;
const CHORUS_EMBED = join(import.meta.dirname, "embed", "chorus-embed");

export class EmbedderUnavailable extends Error {}

/** Embeds text in a chorus-llm subprocess; vectors come back unit-length, so a dot product is their cosine. */
export function chorusEmbedder({ binary = CHORUS_EMBED, model = GEMMA } = {}) {
  return {
    name: basename(model.file),
    queries: (texts) => runChorusEmbed(binary, model.file, texts.map((text) => model.query + text)),
    documents: (texts) => runChorusEmbed(binary, model.file, texts.map((text) => model.document + text)),
  };
}

/** Embed events and facts logged since the last search, dropping vectors left by a previous model. */
export function embedNewText(log, embedder) {
  log.prepare("DELETE FROM event_vectors WHERE model != ?").run(embedder.name);
  log.prepare("DELETE FROM fact_vectors WHERE model != ?").run(embedder.name);
  const chunks = unembeddedEvents(log, embedder.name).flatMap(({ id, content }) =>
    chunksOf(content).map((text, chunk) => ({ id, chunk, text })));
  const facts = log.prepare(`
    SELECT id, fact AS text FROM facts
    WHERE NOT EXISTS (SELECT 1 FROM fact_vectors WHERE fact_id = facts.id AND model = ?)`).all(embedder.name);
  if (chunks.length + facts.length === 0) return;

  const vectors = embedder.documents([...chunks, ...facts].map(({ text }) => text));
  transaction(log, () => {
    const event = log.prepare("INSERT OR IGNORE INTO event_vectors (event_id, chunk, model, vector) VALUES (?, ?, ?, ?)");
    const fact = log.prepare("INSERT OR IGNORE INTO fact_vectors (fact_id, model, vector) VALUES (?, ?, ?)");
    chunks.forEach(({ id, chunk }, i) => event.run(id, chunk, embedder.name, blobOf(vectors[i])));
    facts.forEach(({ id }, i) => fact.run(id, embedder.name, blobOf(vectors[chunks.length + i])));
  });
}

/** Rank events and facts by their best chunk's similarity to the query vector. */
export function nearest(log, query, { model, project, limit }) {
  const events = log.prepare(`
    SELECT v.event_id AS id, v.chunk, v.vector
    FROM event_vectors v JOIN events e ON e.id = v.event_id JOIN sessions s ON s.id = e.session_id
    WHERE v.model = ? AND (? IS NULL OR s.project = ?)`).all(model, project, project);
  const facts = log.prepare(`
    SELECT v.fact_id AS id, 0 AS chunk, v.vector
    FROM fact_vectors v JOIN facts f ON f.id = v.fact_id
    WHERE v.model = ? AND (? IS NULL OR f.project IN (?, '${EVERYWHERE}'))`).all(model, project, project);
  return { events: bestPerId(events, query, limit), facts: bestPerId(facts, query, limit) };
}

export function chunksOf(text) {
  const chunks = [];
  for (let start = 0; start < text.length; start += CHUNK_CHARS) chunks.push(text.slice(start, start + CHUNK_CHARS));
  return chunks;
}

function unembeddedEvents(log, model) {
  return log.prepare(`
    SELECT id, content FROM events
    WHERE kind IN (SELECT value FROM json_each(?)) AND content != ''
      AND NOT EXISTS (SELECT 1 FROM event_vectors WHERE event_id = events.id AND model = ?)
    ORDER BY id`).all(JSON.stringify(EMBEDDED_KINDS), model);
}

function bestPerId(rows, query, limit) {
  const best = new Map();
  for (const { id, chunk, vector } of rows) {
    const score = dot(query, vectorOf(vector));
    if (!(best.get(id)?.score >= score)) best.set(id, { id, chunk, score });
  }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, limit);
}

function dot(a, b) {
  if (a.length !== b.length) return -Infinity;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

function blobOf(vector) {
  return new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength);
}

/** Copy first: a Float32Array view needs a 4-byte-aligned offset, which SQLite's blob need not have. */
function vectorOf(blob) {
  return new Float32Array(new Uint8Array(blob).buffer);
}

/** chorus-embed reads NUL-separated texts and writes, per text, a uint32 dimension then that many float32s. */
function runChorusEmbed(binary, model, texts) {
  if (!existsSync(binary)) throw new EmbedderUnavailable(`${binary} is not built; run memory/embed/build.sh`);
  if (!existsSync(model)) throw new EmbedderUnavailable(`${model} is missing; run memory/embed/build.sh`);
  if (texts.length === 0) return [];
  const run = spawnSync(binary, [model], { input: texts.join("\0"), maxBuffer: 1 << 30 });
  if (run.status !== 0) throw new Error(`chorus-embed failed: ${run.stderr.toString().trim() || run.error?.message}`);
  return vectorsIn(run.stdout);
}

function vectorsIn(output) {
  const vectors = [];
  for (let offset = 0; offset < output.length; ) {
    const dimension = output.readUInt32LE(offset);
    offset += 4;
    vectors.push(new Float32Array(output.buffer.slice(output.byteOffset + offset, output.byteOffset + offset + dimension * 4)));
    offset += dimension * 4;
  }
  return vectors;
}
