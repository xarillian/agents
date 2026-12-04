import assert from "node:assert/strict";
import test from "node:test";
import { completeEffortLevel, readEffortRequest } from "../effort.ts";

const CODEX_LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;

test("accepts a supported effort level (case-insensitive, trimmed)", () => {
	assert.deepEqual(readEffortRequest(" XHigh ", CODEX_LEVELS), { kind: "level", level: "xhigh" });
});

test("reports unsupported effort levels rather than clamping", () => {
	assert.deepEqual(readEffortRequest("minimal", CODEX_LEVELS), { kind: "unsupported", requested: "minimal" });
});

test("returns unspecified when argument is blank", () => {
	assert.deepEqual(readEffortRequest("   ", CODEX_LEVELS), { kind: "unspecified" });
});

test("completes only accepted levels matching the typed prefix", () => {
	assert.deepEqual(completeEffortLevel("x", CODEX_LEVELS), [{ value: "xhigh", label: "xhigh" }]);
	assert.equal(completeEffortLevel("off", CODEX_LEVELS), null);
});
