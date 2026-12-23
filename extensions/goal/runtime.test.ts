import assert from "node:assert/strict";
import { test } from "node:test";
import { createEventBus, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { GoalRuntime } from "./runtime.ts";
import { createGoal } from "./state.ts";

function harness() {
	const sent: { customType: string; details?: unknown }[] = [];
	const pi = {
		events: createEventBus(),
		appendEntry: () => undefined,
		sendMessage: (message: { customType: string; details?: unknown }) => {
			sent.push(message);
		},
	} as unknown as ExtensionAPI;
	const ctx = {
		isIdle: () => true,
		hasPendingMessages: () => false,
		ui: {
			notify: () => undefined,
		},
	};
	const runtime = new GoalRuntime(pi);
	runtime.setGoal(createGoal("test objective"));
	return { runtime, ctx, sent };
}

const assistant = (text: string) => ({
	role: "assistant",
	content: [{ type: "text", text }],
	stopReason: "stop",
});

test("automatic continuation has no default turn limit", () => {
	const { runtime, ctx, sent } = harness();
	const goal = runtime.goal;
	assert.ok(goal);
	goal.automaticTurns = 10_000;

	runtime.finishAgent([assistant("progress")]);
	runtime.settled(ctx);

	assert.equal(goal.status, "active");
	assert.equal(sent.length, 1);
});

test("explicit wait defers automatic continuation until background work ends", () => {
	const { runtime, ctx, sent } = harness();
	runtime.setRunningWork("background-tasks", ["bg-1"], ctx);
	assert.ok(runtime.wait());
	runtime.finishAgent([assistant("progress")]);
	runtime.settled(ctx);
	assert.equal(sent.length, 0);

	runtime.setRunningWork("background-tasks", [], ctx);
	assert.equal(sent.length, 1);
});

test("background work starting after agent finishes allows continuation", () => {
	const { runtime, ctx, sent } = harness();
	runtime.startPrompt(ctx);
	runtime.beforeAgentStart(sent[0]);
	runtime.finishAgent([assistant("progress")]);
	runtime.setRunningWork("background-tasks", ["bg-2"], ctx);
	runtime.settled(ctx);
	assert.equal(sent.length, 2);

	runtime.setRunningWork("background-tasks", [], ctx);
	assert.equal(sent.length, 2);
});

test("continuation dropped during compaction is re-driven after compaction", async () => {
	const { runtime, ctx, sent } = harness();
	let idle = false;
	ctx.isIdle = () => idle;

	runtime.startPrompt(ctx);
	assert.equal(sent.length, 0);

	idle = true;
	await runtime.settleAfterContextChange(ctx);
	assert.equal(sent.length, 1);
});

test("compaction re-drive does not resume a paused goal", async () => {
	const { runtime, ctx, sent } = harness();
	let idle = false;
	ctx.isIdle = () => idle;

	runtime.startPrompt(ctx);
	runtime.pause(ctx);
	idle = true;
	await runtime.settleAfterContextChange(ctx);

	assert.equal(sent.length, 0);
	assert.equal(runtime.goal?.status, "paused");
});

test("goal-owned background task completion during compaction is re-driven after compaction", async () => {
	const { runtime, ctx, sent } = harness();
	runtime.startPrompt(ctx);
	runtime.beforeAgentStart(sent[0]);
	runtime.setRunningWork("background-tasks", ["bg-1"], ctx);
	assert.ok(runtime.wait());
	runtime.finishAgent([assistant("waiting for background work")]);
	runtime.settled(ctx);
	assert.equal(sent.length, 1);

	let idle = false;
	ctx.isIdle = () => idle;
	runtime.setRunningWork("background-tasks", [], ctx);
	assert.equal(sent.length, 1);

	idle = true;
	await runtime.settleAfterContextChange(ctx);
	assert.equal(sent.length, 2);
});
