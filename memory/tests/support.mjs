import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { redisAt } from "../cache.mjs";
import { openLog } from "../log.mjs";

export const at = "2026-12-03T10:00:00.000Z";

/** One line of a Claude Code transcript. */
export function claudeSaid(role, content, extra = {}) {
  return { type: role, timestamp: at, message: { role, content }, ...extra };
}

const ALPHANUMERIC = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

/** Made up on each run: a token-shaped literal in a public repository trips GitHub's own scanner. */
export function fakeToken() {
  return "ghp_" + Array.from(randomBytes(36), (byte) => ALPHANUMERIC[byte % ALPHANUMERIC.length]).join("");
}

export function scratch() {
  return mkdtempSync(join(tmpdir(), "memory-"));
}

export function emptyLog() {
  return openLog(join(scratch(), "memory.db"));
}

export function jsonl(file, records) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, jsonlText(records));
  return file;
}

export function jsonlText(records) {
  return records.map((record) => JSON.stringify(record) + "\n").join("");
}

export function contents(log, sessionId) {
  return log.prepare("SELECT kind, tool, content FROM events WHERE session_id = ? ORDER BY seq").all(sessionId).map((event) => ({ ...event }));
}

/** A throwaway Redis on a socket of its own, so tests never touch the facts this machine really holds. */
export async function startRedis(t) {
  const dir = scratch();
  const socket = join(dir, "redis.sock");
  const server = spawn("redis-server", ["--port", "0", "--unixsocket", socket, "--save", "", "--dir", dir], { stdio: "ignore" });
  t.after(() => server.kill());
  let failure;
  server.on("error", (error) => (failure = error));
  server.on("exit", (code) => (failure ??= new Error(`redis-server exited with ${code}`)));
  while (!existsSync(socket)) {
    if (failure) throw failure;
    await sleep(20);
  }
  return redisAt("-s", socket);
}

export function git(cwd, ...args) {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
}
