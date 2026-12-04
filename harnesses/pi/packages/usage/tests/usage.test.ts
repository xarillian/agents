import assert from "node:assert/strict";
import test from "node:test";
import {
	type UsageResult,
	type UsageSnapshot,
	collectUsage,
	compactCountdown,
	discoverCredentials,
	endpoints,
	formatStatus,
	normalize,
	plainStyle,
	providerForModel,
	remainingBar,
	usageLines,
} from "../usage.ts";

function response(body: unknown, ok = true, status = 200) {
	return { ok, status, json: async () => body };
}

/** Local time, because the screen prints reset clocks in the reader's timezone. */
const AFTERNOON = new Date(2026, 8, 5, 15, 0, 0).getTime();

function screen(): UsageSnapshot {
	const inTwoAndAHalfDays = AFTERNOON + (2 * 24 + 15) * 3_600_000;
	return {
		results: [
			{
				provider: "claude",
				name: "Claude Code",
				configured: true,
				fetchedAt: AFTERNOON,
				windows: [
					{ label: "session (5h)", remaining: 87, resetAt: AFTERNOON + 56 * 60_000 },
					{ label: "weekly (7d)", remaining: 81, resetAt: inTwoAndAHalfDays },
					{ label: "weekly opus (7d)", remaining: 62, resetAt: inTwoAndAHalfDays },
				],
			},
			{
				provider: "openrouter",
				name: "OpenRouter",
				configured: true,
				fetchedAt: AFTERNOON - 12 * 60_000,
				credits: { state: "balance", amount: 10, currency: "USD", decimals: 2 },
			},
		],
	};
}

test("renders fixed-width remaining bars", () => {
	assert.equal(remainingBar(0), "[░░░░░░░░░░]");
	assert.equal(remainingBar(51), "[█████░░░░░]");
	assert.equal(remainingBar(100), "[██████████]");
	assert.equal(remainingBar(60, "claude"), "[◆◆◆◆◆◆◇◇◇◇]");
});

test("preserves multiline headings returned by custom styles", () => {
	const style = { ...plainStyle, heading: () => "USAGE\nUSAGE" };
	assert.equal(usageLines(screen(), style, AFTERNOON)[0], "USAGE\nUSAGE");
});

test("displays per-provider fetch age independently", () => {
	assert.deepEqual(usageLines(screen(), plainStyle, AFTERNOON), [
		"Usage",
		"",
		"◆ Claude Code · updated just now",
		"session (5h)     [◆◆◆◆◆◆◆◆◆◇]  87% remaining · resets in 56m (3:56 pm)",
		"weekly (7d)      [◆◆◆◆◆◆◆◆◇◇]  81% remaining · resets in 2d15h (08/09 6:00 am)",
		"weekly opus (7d) [◆◆◆◆◆◆◇◇◇◇]  62% remaining · resets in 2d15h (08/09 6:00 am)",
		"",
		"◇ OpenRouter · updated 12m ago",
		"",
		"Usage credits: $10.00 remaining",
	]);
});

test("computes relative fetch age and reset countdowns against the passed clock", () => {
	const lines = usageLines(screen(), plainStyle, AFTERNOON + 12 * 60_000);
	assert.equal(lines[2], "◆ Claude Code · updated 12m ago");
	assert.equal(lines[7], "◇ OpenRouter · updated 24m ago");
	assert.match(lines[3]!, /resets in 44m \(3:56 pm\)/);
});

test("omits age suffix when fetchedAt is absent", () => {
	const legacy = { results: [{ provider: "openrouter", name: "OpenRouter", configured: true } as unknown as UsageResult] };
	assert.equal(usageLines(legacy, plainStyle, AFTERNOON)[2], "◇ OpenRouter");
});

test("displays unavailable status for configured providers that fail to fetch", () => {
	const snapshot: UsageSnapshot = {
		results: [{ provider: "openrouter", name: "OpenRouter", configured: true, fetchedAt: AFTERNOON, unavailable: "request failed" }],
	};
	assert.deepEqual(usageLines(snapshot, plainStyle, AFTERNOON), [
		"Usage",
		"",
		"◇ OpenRouter · updated just now",
		"unavailable (request failed)",
	]);
});

test("normalizes arbitrary duration-named quota windows", () => {
	const data = normalize("claude", {
		seven_day_opus: { utilization: 38 },
		five_hour: { utilization: 13 },
		seven_day: { utilization: 19 },
		thirty_day_experimental: { utilization: 5 },
		account_uuid: "not-a-window",
	});
	assert.deepEqual(data, {
		windows: [
			{ label: "session (5h)", remaining: 87, resetAt: undefined },
			{ label: "weekly (7d)", remaining: 81, resetAt: undefined },
			{ label: "weekly opus (7d)", remaining: 62, resetAt: undefined },
			{ label: "30d experimental", remaining: 95, resetAt: undefined },
		],
	});
});

test("ignores non-window objects that happen to carry utilization", () => {
	assert.deepEqual(
		normalize("claude", {
			five_hour: { utilization: 13 },
			nimbus_quill: { utilization: 0, limit_dollars: 20, remaining_dollars: 20, resets_at: 1 },
			extra_usage: { utilization: 0, is_enabled: true, used_credits: 0, monthly_limit: 50 },
			tangelo: { utilization: 0 },
		}),
		{ windows: [{ label: "session (5h)", remaining: 87, resetAt: undefined }] },
	);
});

test("scales Anthropic minor currency units by exponent", () => {
	assert.deepEqual(
		normalize("claude", { spend: { enabled: true, balance: { amount_minor: 14_000, currency: "CAD", exponent: 2 } } }),
		{ credits: { state: "balance", amount: 140, currency: "CAD", decimals: 2 } },
	);
	assert.deepEqual(
		normalize("claude", { spend: { enabled: true, balance: { amount_minor: 9_500, currency: "JPY", exponent: 0 } } }),
		{ credits: { state: "balance", amount: 9_500, currency: "JPY", decimals: 0 } },
	);
});

test("includes disabled reason when usage credits are off", () => {
	assert.deepEqual(
		normalize("claude", { spend: { enabled: false, balance: null, disabled_reason: "out_of_credits" } }),
		{ credits: { state: "off", reason: "out of credits" } },
	);
	assert.deepEqual(normalize("claude", { spend: { enabled: false, balance: null } }), { credits: { state: "off" } });
});

test("normalizes OpenRouter credit balance", () => {
	const balance = (amount: number) => ({ state: "balance", amount, currency: "USD", decimals: 2 });
	assert.deepEqual(normalize("openrouter", { data: { total_credits: 14.6, total_usage: 1.2 } }), { credits: balance(13.4) });
	assert.deepEqual(normalize("openrouter", { data: { total_credits: 1, total_usage: 2 } }), { credits: balance(0) });
	assert.equal(normalize("openrouter", { data: { total_credits: 4.6 } }), undefined);
	assert.equal(
		formatStatus("openrouter", { provider: "openrouter", name: "OpenRouter", configured: true, credits: balance(13.4) }),
		"◇ openrouter $13.40 left",
	);
});

test("formats reset countdowns and maps active providers safely", () => {
	const now = Date.UTC(2026, 0, 2, 1, 34, 5);
	assert.equal(compactCountdown(now - 1, now), "now");
	assert.equal(compactCountdown("not-a-date", now), undefined);
	assert.equal(compactCountdown(now + 100 * 86_400_000, now), "100d");
	assert.equal(compactCountdown(now + 90 * 60_000, now), "1h30m");
	assert.equal(providerForModel("anthropic"), "claude");
	assert.equal(providerForModel("openrouter"), "openrouter");
	assert.equal(providerForModel("other"), undefined);
});

test("starts all provider requests concurrently and keeps successes after a failure", async () => {
	let active = 0;
	let maximumActive = 0;
	const snapshot = await collectUsage(
		{
			claude: { token: "claude" },
			openrouter: { token: "openrouter" },
		},
		async (url) => {
			active++;
			maximumActive = Math.max(maximumActive, active);
			await new Promise((resolve) => setTimeout(resolve, 5));
			active--;
			if (url === endpoints.openrouter) throw new Error("offline");
			return response({ five_hour: { utilization: 40 } });
		},
		AFTERNOON,
	);

	assert.equal(maximumActive, 2);
	assert.deepEqual(snapshot.results, [
		{
			provider: "claude",
			name: "Claude Code",
			configured: true,
			fetchedAt: AFTERNOON,
			windows: [{ label: "session (5h)", remaining: 60, resetAt: undefined }],
		},
		{ provider: "openrouter", name: "OpenRouter", configured: true, fetchedAt: AFTERNOON, unavailable: "request failed" },
	]);
});

test("skips requests and output for unconfigured providers", async () => {
	let requests = 0;
	const snapshot = await collectUsage({}, async () => {
		requests++;
		return response({});
	}, AFTERNOON);

	assert.equal(requests, 0);
	assert.deepEqual(
		snapshot.results.map((result) => [result.provider, result.configured, result.unavailable]),
		[
			["claude", false, "no credential"],
			["openrouter", false, "no credential"],
		],
	);
	assert.deepEqual(usageLines(snapshot, plainStyle, AFTERNOON), ["Usage"]);
});

test("treats unreadable credential files as absent", async () => {
	assert.deepEqual(
		await discoverCredentials({
			homeDir: "/home/test",
			agentDir: "/home/test/pi",
			env: {},
			readJson: async () => {
				throw new Error("permission denied");
			},
		}),
		{ claude: undefined, openrouter: undefined },
	);
});

test("uses fresh Pi OAuth credentials without writing auth files", async () => {
	const now = 1_700_000_000_000;
	const paths: string[] = [];
	const credentials = await discoverCredentials({
		homeDir: "/home/test",
		agentDir: "/home/test/pi",
		now: () => now,
		env: { OPENROUTER_API_KEY: "environment-key" },
		readJson: async (path) => {
			paths.push(path);
			return {
				"/home/test/.claude/.credentials.json": { claudeAiOauth: { accessToken: "local-claude", expiresAt: now + 1000 } },
				"/home/test/pi/auth.json": {
					anthropic: { type: "oauth", access: "runtime-claude", refresh: "unused", expires: now + 1000 },
					openrouter: { type: "api_key", key: "runtime-openrouter" },
				},
			}[path];
		},
	});

	assert.deepEqual(paths.sort(), ["/home/test/.claude/.credentials.json", "/home/test/pi/auth.json"]);
	assert.deepEqual(credentials, {
		claude: { token: "runtime-claude" },
		openrouter: { token: "runtime-openrouter" },
	});
});

test("falls back from expired Pi OAuth to local credentials and environment", async () => {
	const now = 1_700_000_000_000;
	const credentials = await discoverCredentials({
		homeDir: "/home/test",
		agentDir: "/home/test/pi",
		now: () => now,
		env: { OPENROUTER_API_KEY: "environment-key" },
		readJson: async (path) => {
			if (path.endsWith(".claude/.credentials.json")) return { claudeAiOauth: { accessToken: "local-claude", expiresAt: now + 1000 } };
			return {
				anthropic: { type: "oauth", access: "expired-claude", refresh: "unused", expires: now - 1 },
			};
		},
	});

	assert.deepEqual(credentials, {
		claude: { token: "local-claude" },
		openrouter: { token: "environment-key" },
	});
});

test("uses only exact official endpoints, GET, auth headers, redirects blocked, and finite signals", async () => {
	const requests: Array<{ url: string; init: RequestInit }> = [];
	await collectUsage(
		{
			claude: { token: "claude-token" },
			openrouter: { token: "openrouter-token" },
		},
		async (url, init) => {
			requests.push({ url, init });
			return response({ data: { total_credits: 0, total_usage: 0 } });
		},
	);

	assert.deepEqual(requests.map(({ url }) => url), [endpoints.claude, endpoints.openrouter]);
	for (const { init } of requests) {
		assert.equal(init.method, "GET");
		assert.equal(init.redirect, "error");
		assert.ok(init.signal instanceof AbortSignal);
		assert.equal((init.signal as AbortSignal).aborted, false);
	}

	const claudeHeaders = new Headers(requests[0]!.init.headers);
	assert.equal(claudeHeaders.get("authorization"), "Bearer claude-token");
	assert.equal(claudeHeaders.get("accept"), "application/json");
	assert.equal(claudeHeaders.get("anthropic-beta"), "oauth-2025-04-20");
	assert.equal(new Headers(requests[1]!.init.headers).get("authorization"), "Bearer openrouter-token");
});
