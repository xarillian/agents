import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const MEMORY = join(homedir(), ".agents", "memory", "memory.mjs");

/** Pi has no shell hooks, so this extension feeds session start/end events to `memory.mjs`. */
export default function (pi: ExtensionAPI) {
	let context = Promise.resolve("");

	pi.on("session_start", (_event, ctx) => {
		context = memory("context", ctx);
	});

	pi.on("before_agent_start", async (event) => {
		const contextText = await context;
		if (contextText) event.systemPromptOptions.sections.memory = contextText;
	});

	pi.on("agent_end", (_event, ctx) => {
		const hasSessionFile = ctx.sessionManager.getSessionFile() !== undefined;
		if (hasSessionFile) void memory("ingest", ctx);
	});
}

/** Resolve hook stdout, or return an empty string on error so memory never blocks a session. */
function memory(command: "context" | "ingest", ctx: ExtensionContext): Promise<string> {
	const session = {
		session_id: ctx.sessionManager.getSessionId(),
		transcript_path: ctx.sessionManager.getSessionFile(),
		cwd: ctx.cwd,
	};
	return new Promise((resolve) => {
		const child = execFile(MEMORY, [command, "--harness", "pi"], (error, printed) => resolve(error ? "" : printed.trim()));
		child.stdin?.end(JSON.stringify(session));
	});
}
