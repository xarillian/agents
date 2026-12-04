import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { inlineImports, resolveImportPath } from "../index.ts";

const root = mkdtempSync(join(tmpdir(), "host-context-"));
const agents = join(root, "AGENTS.md");
writeFileSync(join(root, "host-context.md"), "# Host Context\n\n**Time Zone:** `America/Regina`\n");
mkdirSync(join(root, "profiles"));

test("inlines @path import lines with target file content", () => {
	const content = "# Engineering\n\n@./host-context.md\n";

	assert.equal(inlineImports({ path: agents, content }), "# Engineering\n\n# Host Context\n\n**Time Zone:** `America/Regina`\n");
});

test("keeps @path import line unchanged when target file is missing", () => {
	const content = "@./missing.md\n";

	assert.equal(inlineImports({ path: agents, content }), content);
});

test("keeps @path import line unchanged when target is a directory", () => {
	const content = "@./profiles\n";

	assert.equal(inlineImports({ path: agents, content }), content);
});

test("ignores @ references mid-sentence", () => {
	const content = "Ask @./host-context.md about it.\n";

	assert.equal(inlineImports({ path: agents, content }), content);
});

test("resolves ~/ imports relative to the home directory", () => {
	assert.equal(resolveImportPath("~/.agents/host-context.md", agents), join(homedir(), ".agents/host-context.md"));
});

test("resolves relative imports against the importing file's directory", () => {
	assert.equal(resolveImportPath("../host-context.md", "/home/me/.agents/profiles/AGENTS.md"), "/home/me/.agents/host-context.md");
});
