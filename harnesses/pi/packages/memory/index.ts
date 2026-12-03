import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const MEMORY = join(homedir(), ".agents", "memory", "memory.mjs");

/** Pi has no hooks to configure, so this does for Pi what the SessionStart and Stop hooks do for the other harnesses. */
export default function (pi: ExtensionAPI) {
	let context = "";

	pi.on("session_start", async (_event, ctx) => {
		context = await memory("context", ctx);
	});

	pi.on("before_agent_start", (event) => {
		if (context) event.systemPromptOptions.sections.memory = context;
	});

	pi.on("agent_end", (_event, ctx) => {
		const kept = ctx.sessionManager.getSessionFile() !== undefined;
		if (kept) void memory("ingest", ctx);
	});
}

/** Resolves what the command printed, or nothing when it failed: memory is never worth breaking a session over. */
function memory(command: "context" | "ingest", ctx: ExtensionContext): Promise<string> {
	const session = {
		session_id: ctx.sessionManager.getSessionId(),
		transcript_path: ctx.sessionManager.getSessionFile(),
		cwd: ctx.cwd,
	};
	return new Promise((resolve) => {
		const child = spawn(MEMORY, [command, "--harness", "pi"], { stdio: ["pipe", "pipe", "ignore"] });
		let printed = "";
		child.stdout.on("data", (chunk) => (printed += chunk));
		child.on("error", () => resolve(""));
		child.on("close", (code) => resolve(code === 0 ? printed.trim() : ""));
		child.stdin.end(JSON.stringify(session));
	});
}
