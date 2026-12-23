import assert from "node:assert/strict";
import { test } from "node:test";
import { callKey, LoopGuard } from "./guard.ts";

const LIST = callKey("bg", { action: "list" });
const READ = callKey("bg", { action: "read", id: "bg-1" });

test("blocks a call or a cycle of calls that completed twice within 30 seconds", () => {
	const single = new LoopGuard();
	single.record(LIST, 0);
	single.record(LIST, 1_000);
	assert.equal(single.cycleSize(LIST, 2_000), 1);

	const pair = new LoopGuard();
	for (const at of [0, 1_000]) {
		pair.record(LIST, at);
		pair.record(READ, at);
	}
	assert.equal(pair.cycleSize(LIST, 2_000), 2);
});

test("does not block before two repetitions, after the window, or for a call outside the cycle", () => {
	const once = new LoopGuard();
	once.record(LIST, 0);
	assert.equal(once.cycleSize(LIST, 1_000), undefined);

	const stale = new LoopGuard();
	stale.record(LIST, 0);
	stale.record(LIST, 1_000);
	assert.equal(stale.cycleSize(LIST, 31_001), undefined);

	const other = new LoopGuard();
	other.record(LIST, 0);
	other.record(LIST, 1_000);
	assert.equal(other.cycleSize(READ, 2_000), undefined);

	const partial = new LoopGuard();
	partial.record(LIST, 0);
	partial.record(LIST, 1_000);
	partial.record(READ, 2_000);
	assert.equal(partial.cycleSize(READ, 3_000), undefined);
});
