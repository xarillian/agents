import assert from "node:assert/strict";
import test from "node:test";
import { withEllipses } from "../ellipsis.ts";
import { appendQuote, firstLine } from "../quote.ts";

const REPLY = [
	"The detector reads the final reply. source has three producers and zero consumers. Nothing in **Chorus** logs below `Warn`.",
	"",
	"- Keep the cache warm between runs",
	"1. Drop the cache: it costs 2 GiB",
].join("\n");

const quote = (selection: string) => withEllipses(selection, ["An older reply.", REPLY]);

test("omits ellipses for a complete sentence with or without its trailing period", () => {
	assert.equal(quote("source has three producers and zero consumers."), "source has three producers and zero consumers.");
	assert.equal(quote("Nothing in Chorus logs below Warn"), "Nothing in Chorus logs below Warn");
});

test("adds ellipses at sentence boundaries where the selection was cut", () => {
	assert.equal(quote("source has three producers"), "source has three producers…");
	assert.equal(quote("zero consumers."), "…zero consumers.");
	assert.equal(quote("three producers and"), "…three producers and…");
});

test("treats list item starts and post-colon clauses as openings", () => {
	assert.equal(quote("Keep the cache warm"), "Keep the cache warm…");
	assert.equal(quote("it costs 2 GiB"), "it costs 2 GiB");
});

test("matches reply text across stripped Markdown formatting", () => {
	assert.equal(quote("in Chorus logs below Warn."), "…in Chorus logs below Warn.");
});

test("leaves selections not found in any reply unchanged", () => {
	assert.equal(withEllipses("cargo build failed", [REPLY]), "cargo build failed");
});

test("inserts quote first with trailing blank line into an empty editor", () => {
	assert.equal(appendQuote("", "source has three producers."), "> source has three producers.\n\n");
});

test("separates quote from preceding draft text as its own paragraph", () => {
	assert.equal(appendQuote("two things first:", "one"), "\n\n> one\n\n");
	assert.equal(appendQuote("before\n\n", "one"), "> one\n\n");
});

test("quotes multi-line selections as one block including blank lines", () => {
	assert.equal(appendQuote("", "The flow:\n\n1. parse"), "> The flow:\n>\n> 1. parse\n\n");
});

test("truncates multi-line offer previews to the first line", () => {
	assert.equal(firstLine("one line\nand another"), "one line …");
});
