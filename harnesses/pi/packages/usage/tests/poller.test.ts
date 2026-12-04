import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createPoller } from "../poller.ts";

const MINUTE = 60_000;

function clock(t: TestContext) {
	t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
	return async (ms: number) => {
		t.mock.timers.tick(ms);
		// setImmediate stays real, so awaiting one lands after the fetch promises have settled.
		await new Promise((resolve) => setImmediate(resolve));
	};
}

function recorder() {
	const at: number[] = [];
	const state = { reachable: true };
	return {
		at,
		state,
		fetch: async () => {
			at.push(Date.now());
			return state.reachable;
		},
	};
}

test("polls once per minute while the session is running", async (t) => {
	const tick = clock(t);
	const usage = recorder();
	const poller = createPoller(usage.fetch);

	poller.start();
	await tick(0);
	assert.deepEqual(usage.at, [0]);

	await tick(MINUTE);
	await tick(MINUTE);
	assert.deepEqual(usage.at, [0, MINUTE, 2 * MINUTE]);
});

test("throttles burst turn-end requests to the minimum gap", async (t) => {
	const tick = clock(t);
	const usage = recorder();
	const poller = createPoller(usage.fetch);

	poller.start();
	await tick(0);

	await tick(1_000);
	poller.request();
	await tick(13_000);
	poller.request();
	assert.deepEqual(usage.at, [0]);

	await tick(1_000);
	poller.request();
	await tick(0);
	assert.deepEqual(usage.at, [0, 15_000]);
});

test("fetches immediately on refresh() regardless of minimum gap", async (t) => {
	const tick = clock(t);
	const usage = recorder();
	const poller = createPoller(usage.fetch);

	poller.start();
	await tick(0);

	await tick(1_000);
	poller.refresh();
	await tick(0);
	assert.deepEqual(usage.at, [0, 1_000]);
});

test("backs off along the retry ladder when the provider is unreachable", async (t) => {
	const tick = clock(t);
	const usage = recorder();
	usage.state.reachable = false;
	const poller = createPoller(usage.fetch);

	poller.start();
	await tick(0);

	await tick(MINUTE);
	assert.deepEqual(usage.at, [0]);

	await tick(MINUTE);
	assert.deepEqual(usage.at, [0, 2 * MINUTE]);

	await tick(4 * MINUTE);
	assert.deepEqual(usage.at, [0, 2 * MINUTE]);

	await tick(MINUTE);
	assert.deepEqual(usage.at, [0, 2 * MINUTE, 7 * MINUTE]);
});

test("stops polling after exhausting the retry ladder", async (t) => {
	const tick = clock(t);
	const usage = recorder();
	usage.state.reachable = false;
	const poller = createPoller(usage.fetch);

	poller.start();
	await tick(0);
	await tick(2 * MINUTE);
	await tick(5 * MINUTE);
	assert.deepEqual(usage.at, [0, 2 * MINUTE, 7 * MINUTE]);

	await tick(60 * MINUTE);
	assert.deepEqual(usage.at, [0, 2 * MINUTE, 7 * MINUTE]);
});

test("allows turn-end requests to revive a poller that exhausted retries", async (t) => {
	const tick = clock(t);
	const usage = recorder();
	usage.state.reachable = false;
	const poller = createPoller(usage.fetch);

	poller.start();
	await tick(0);
	await tick(2 * MINUTE);
	await tick(5 * MINUTE);
	await tick(60 * MINUTE);

	poller.request();
	await tick(0);
	assert.deepEqual(usage.at, [0, 2 * MINUTE, 7 * MINUTE, 67 * MINUTE]);

	usage.state.reachable = true;
	await tick(5 * MINUTE);
	poller.request();
	await tick(0);
	assert.equal(usage.at.length, 5);

	await tick(MINUTE);
	assert.equal(usage.at.length, 6);
});

test("applies backoff delay to turn-end requests while failing", async (t) => {
	const tick = clock(t);
	const usage = recorder();
	usage.state.reachable = false;
	const poller = createPoller(usage.fetch);

	poller.start();
	await tick(0);

	await tick(30_000);
	poller.request();
	await tick(0);
	assert.deepEqual(usage.at, [0]);
});

test("resets to normal polling cadence once a retry succeeds", async (t) => {
	const tick = clock(t);
	const usage = recorder();
	usage.state.reachable = false;
	const poller = createPoller(usage.fetch);

	poller.start();
	await tick(0);

	usage.state.reachable = true;
	await tick(2 * MINUTE);
	assert.deepEqual(usage.at, [0, 2 * MINUTE]);

	await tick(MINUTE);
	assert.deepEqual(usage.at, [0, 2 * MINUTE, 3 * MINUTE]);
});

test("drops concurrent triggers while a fetch is already in flight", async (t) => {
	const tick = clock(t);
	const at: number[] = [];
	const poller = createPoller(() => {
		at.push(Date.now());
		return new Promise<boolean>(() => {});
	});

	poller.start();
	await tick(0);
	await tick(5 * MINUTE);
	poller.request();
	poller.refresh();
	await tick(0);

	assert.deepEqual(at, [0]);
});

test("stops polling and ignores triggers after stop()", async (t) => {
	const tick = clock(t);
	const usage = recorder();
	const poller = createPoller(usage.fetch);

	poller.start();
	await tick(0);
	poller.stop();

	await tick(10 * MINUTE);
	poller.request();
	poller.refresh();
	await tick(0);

	assert.deepEqual(usage.at, [0]);
});

test("reschedules the next poll when an external sweep calls note(true)", async (t) => {
	const tick = clock(t);
	const usage = recorder();
	const poller = createPoller(usage.fetch);

	poller.start();
	await tick(0);
	await tick(30_000);

	poller.note(true);
	await tick(30_000);
	assert.deepEqual(usage.at, [0]);

	await tick(30_000);
	assert.deepEqual(usage.at, [0, 90_000]);
});

test("revives an exhausted poller when note(true) reports success", async (t) => {
	const tick = clock(t);
	const usage = recorder();
	usage.state.reachable = false;
	const poller = createPoller(usage.fetch);

	poller.start();
	await tick(0);
	await tick(2 * MINUTE);
	await tick(5 * MINUTE);
	assert.deepEqual(usage.at, [0, 2 * MINUTE, 7 * MINUTE]);

	usage.state.reachable = true;
	poller.note(true);
	await tick(MINUTE);
	assert.deepEqual(usage.at, [0, 2 * MINUTE, 7 * MINUTE, 8 * MINUTE]);
});
