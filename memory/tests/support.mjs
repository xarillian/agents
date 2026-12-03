import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { redisAt } from "../facts.mjs";
import { openLog } from "../log.mjs";

export function scratch() {
  return mkdtempSync(join(tmpdir(), "memory-"));
}

export function emptyLog() {
  return openLog(join(scratch(), "memory.db"));
}

export function jsonl(file, records) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, records.map((record) => JSON.stringify(record) + "\n").join(""));
  return file;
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
  while (!existsSync(socket)) await sleep(20);
  return redisAt("-s", socket);
}

export function git(cwd, ...args) {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
}
