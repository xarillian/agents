import assert from "node:assert/strict";
import test from "node:test";
import { createUsageStore } from "../store.ts";
import { type Provider, endpoints } from "../usage.ts";

const AFTERNOON = new Date(2026, 8, 5, 15, 0, 0).getTime();

const ALL_CREDENTIALS = {
	claude: { token: "claude" },
	openrouter: { token: "openrouter" },
};

function providers() {
	const requested: string[] = [];
	const remaining = { claude: 40 };
	return {
		requested,
		remaining,
		fetcher: async (url: string) => {
			requested.push(url);
			if (url === endpoints.claude) return body({ five_hour: { utilization: remaining.claude } });
			return body({ data: { total_credits: 5, total_usage: 1 } });
		},
	};
}

function body(value: unknown) {
	return { ok: true, status: 200, json: async () => value };
}

function storeFor(active: Provider | undefined, clock: { value: number }, fetcher: ReturnType<typeof providers>["fetcher"]) {
	return createUsageStore(() => active, {
		fetcher,
		discover: async () => ALL_CREDENTIALS,
		now: () => clock.value,
	});
}

test("stores all provider results from refreshAll in consistent order", async () => {
	const clock = { value: AFTERNOON };
	const upstream = providers();
	const store = storeFor("claude", clock, upstream.fetcher);

	const snapshot = await store.refreshAll();

	assert.deepEqual(
		snapshot.results.map((result) => result.provider),
		["claude", "openrouter"],
	);
	assert.equal(store.result("claude")?.windows?.[0]?.remaining, 60);
	assert.deepEqual(store.snapshot(), snapshot);
});

test("polls only the active provider while keeping other providers cached", async () => {
	const clock = { value: AFTERNOON };
	const upstream = providers();
	const store = storeFor("claude", clock, upstream.fetcher);

	await store.refreshAll();
	upstream.requested.length = 0;

	clock.value = AFTERNOON + 60_000;
	upstream.remaining.claude = 55;
	store.start();
	await new Promise((resolve) => setImmediate(resolve));

	assert.deepEqual(upstream.requested, [endpoints.claude]);
	assert.equal(store.result("claude")?.fetchedAt, AFTERNOON + 60_000);
	assert.equal(store.result("openrouter")?.fetchedAt, AFTERNOON);
	store.stop();
});

test("ignores out-of-order results older than the cached fetchedAt", async () => {
	const clock = { value: AFTERNOON };
	const upstream = providers();
	const store = storeFor("claude", clock, upstream.fetcher);

	clock.value = AFTERNOON + 60_000;
	upstream.remaining.claude = 55;
	await store.refreshAll();

	clock.value = AFTERNOON;
	upstream.remaining.claude = 40;
	await store.refreshAll();

	assert.equal(store.result("claude")?.windows?.[0]?.remaining, 45);
	assert.equal(store.result("claude")?.fetchedAt, AFTERNOON + 60_000);
});

test("notifies subscribers once per sweep and stops after unsubscribe", async () => {
	const clock = { value: AFTERNOON };
	const upstream = providers();
	const store = storeFor("claude", clock, upstream.fetcher);

	let announcements = 0;
	const unsubscribe = store.subscribe(() => announcements++);

	await store.refreshAll();
	assert.equal(announcements, 1);

	unsubscribe();
	clock.value = AFTERNOON + 60_000;
	await store.refreshAll();
	assert.equal(announcements, 1);
});

test("returns empty results for providers not yet fetched", async () => {
	const clock = { value: AFTERNOON };
	const upstream = providers();
	const store = storeFor(undefined, clock, upstream.fetcher);

	assert.deepEqual(store.snapshot().results, []);
	assert.equal(store.result("claude"), undefined);
	assert.deepEqual(upstream.requested, []);
});
