import assert from "node:assert/strict";
import test from "node:test";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { recentReplies } from "../replies.ts";

const message = (role: "user" | "assistant", text: string) =>
	({ type: "message", message: { role, content: [{ type: "text", text }] } }) as unknown as SessionEntry;

test("returns assistant replies newest first and excludes user messages", () => {
	const branch = [message("user", "hi"), message("assistant", "first reply"), message("user", "more"), message("assistant", "second reply")];

	assert.deepEqual(recentReplies(branch), ["second reply", "first reply"]);
});

test("joins multiple text blocks in a reply and skips tool-only replies", () => {
	const toolOnly = { type: "message", message: { role: "assistant", content: [{ type: "toolCall", name: "bash" }] } } as unknown as SessionEntry;
	const twoBlocks = { type: "message", message: { role: "assistant", content: [{ type: "text", text: "one" }, { type: "text", text: "two" }] } } as unknown as SessionEntry;

	assert.deepEqual(recentReplies([twoBlocks, toolOnly]), ["one\ntwo"]);
});

test("searches at most the last ten replies", () => {
	const branch = Array.from({ length: 12 }, (_, at) => message("assistant", `reply ${at}`));

	assert.deepEqual(recentReplies(branch).at(-1), "reply 2");
});
