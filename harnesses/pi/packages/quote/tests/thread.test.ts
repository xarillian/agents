import assert from "node:assert/strict";
import test from "node:test";
import { drawThread, readThread } from "../thread.ts";

const plain = (text: string) => text;
const PAINT = { border: plain, label: plain, quote: plain, reply: plain };

test("returns messages without quotes unchanged", () => {
	assert.equal(drawThread("just a thought", 60, PAINT), "just a thought");
});

test("renders quotes as a pi-labelled card with the reply arrow beneath", () => {
	assert.equal(
		drawThread("> drop it\n\nok", 60, PAINT),
		["╭─ pi ────╮", "│ drop it │", "╰─────────╯", "\u00a0\u00a0↳\u00a0ok"].join("\\\n"),
	);
});

test("indents multi-line replies two columns with continuation lines aligned", () => {
	const drawn = drawThread("> hello\n\nfirst line\nsecond line", 60, PAINT);
	assert.ok(drawn.endsWith("╯\\\n\u00a0\u00a0↳\u00a0first line\\\n\u00a0\u00a0\u00a0\u00a0second line"));
});

test("preserves paragraph spacing around standalone text and subsequent quote cards", () => {
	const drawn = drawThread("> one\n\nreply\n\nAnother thought\n\n> two\n\nnext reply", 60, PAINT);
	assert.ok(drawn.includes("\u00a0\u00a0↳\u00a0reply\n\nAnother thought\n\n╭"));
	assert.ok(drawn.endsWith("╯\\\n\u00a0\u00a0↳\u00a0next reply"));
});

test("wraps long quotes to equal-width rows within the available space", () => {
	const rows = drawThread("> source has three producers and zero consumers", 24, PAINT).split("\\\n");

	assert.ok(rows.length > 3);
	assert.ok(rows.every((row) => row.length === rows[0]!.length && row.length <= 24));
});

test("escapes Markdown syntax inside quoted text", () => {
	assert.match(drawThread("> a *b* `c`", 40, PAINT), /a \\\*b\\\* \\`c\\`/);
});

test("treats only the first paragraph under a quote as its reply", () => {
	assert.deepEqual(readThread("> one\n\new, drop it\n\nAnother Q: logs?"), [
		{ kind: "quote", lines: ["one"] },
		{ kind: "comment", lines: ["ew, drop it"] },
		{ kind: "text", lines: ["Another Q: logs?"] },
	]);
});
