import assert from "node:assert/strict";
import test from "node:test";
import { withoutCommand } from "../hide-command.ts";

const suggestions = (prefix: string, values: string[]) => ({
	prefix,
	items: values.map((value) => ({ value, label: value })),
});

test("removes hidden command from slash command completions", () => {
	const filtered = withoutCommand(suggestions("/th", ["thinking", "themes"]), "thinking");

	assert.deepEqual(filtered?.items.map((item) => item.value), ["themes"]);
});

test("returns null when hiding the only matching command", () => {
	assert.equal(withoutCommand(suggestions("/thinking", ["thinking"]), "thinking"), null);
});

test("leaves argument and file-path completions intact even if named like the hidden command", () => {
	const argument = suggestions("/effort thi", ["thinking"]);
	const path = suggestions("/home/me/thi", ["thinking"]);

	assert.deepEqual(withoutCommand(argument, "thinking"), argument);
	assert.deepEqual(withoutCommand(path, "thinking"), path);
});
