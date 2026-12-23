import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BackgroundRuntime, type TaskEvent } from "./runtime.ts";

interface Harness {
	runtime: BackgroundRuntime;
	events: TaskEvent[];
	states: string[][];
}

function createHarness(): Harness {
	const events: TaskEvent[] = [];
	const states: string[][] = [];
	const runtime = new BackgroundRuntime(
		(event) => events.push(event),
		(runningTaskIds) => states.push([...runningTaskIds]),
	);
	return { runtime, events, states };
}

async function waitFor(predicate: () => boolean, timeoutMs = 10_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!predicate()) {
		if (Date.now() > deadline) throw new Error("waitFor timed out");
		await delay(20);
	}
}

test("emits exit event with final status and exit code", async () => {
	const { runtime, events } = createHarness();
	try {
		const task = runtime.start("exit 3", process.cwd());
		await waitFor(() => events.some((event) => event.type === "exit"));
		const exit = events.find((event) => event.type === "exit");
		assert.equal(exit?.task.id, task.id);
		assert.equal(exit?.task.status, "failed");
		assert.equal(exit?.task.exitCode, 3);
		assert.equal(events.filter((event) => event.type === "exit").length, 1);
	} finally {
		runtime.shutdown("quit");
	}
});

test("clear removes finished tasks and does not recreate log files", async () => {
	const { runtime } = createHarness();
	try {
		const task = runtime.start("printf 'first\\n%0250000d\\nlast\\n' 1", process.cwd());
		await waitFor(() => runtime.get(task.id)?.status === "completed");
		const logFile = runtime.get(task.id)?.logFile;
		assert.ok(logFile);
		assert.equal(readFileSync(logFile, "utf8"), `first\n${"1".padStart(250_000, "0")}\nlast\n`);
		assert.ok(runtime.read(task.id)?.includes(logFile));
		assert.equal(runtime.clear(), 1);
		assert.equal(runtime.get(task.id), undefined);
		assert.ok(!existsSync(logFile));
		await delay(200);
		assert.ok(!existsSync(logFile));
	} finally {
		runtime.shutdown("quit");
	}
});

test("start rejects sleep above 60 seconds with guidance", () => {
	const { runtime } = createHarness();
	try {
		assert.throws(() => runtime.start("sleep 61", process.cwd()), /Do not sleep to wait/);
		assert.equal(runtime.list().length, 0);
	} finally {
		runtime.shutdown("quit");
	}
});

test("shutdown reports stopped tasks with the reason, clears the task map, and suppresses late events", async () => {
	const { runtime, events, states } = createHarness();
	const task = runtime.start("head -c 250000 /dev/zero; sleep 5", process.cwd());
	await waitFor(() => Boolean(runtime.get(task.id)?.logFile));
	const logFile = runtime.get(task.id)?.logFile;
	assert.ok(logFile);
	runtime.shutdown("reload");
	assert.equal(runtime.list().length, 0);
	const exits = events.filter((event) => event.type === "exit");
	assert.equal(exits.length, 1);
	assert.equal(exits[0]?.task.id, task.id);
	assert.equal(exits[0]?.task.status, "stopped");
	assert.equal(exits[0]?.task.stopReason, "reload");
	const eventCount = events.length;
	const stateCount = states.length;
	await delay(300);
	assert.equal(events.length, eventCount);
	assert.equal(states.length, stateCount);
	assert.ok(!existsSync(logFile));
});

test("reload keeps running tasks and delivers their output", async () => {
	const { runtime: previous, events } = createHarness();
	const task = previous.start("printf resumed", process.cwd());
	const runtime = BackgroundRuntime.reload(previous);
	await waitFor(() => events.some((event) => event.type === "exit" && event.task.id === task.id));
	assert.equal(runtime.output(task.id), "resumed");
	runtime.shutdown("quit");
});

test("quiet tasks emit no events and waitForExit delivers the result", async () => {
	const { runtime, events } = createHarness();
	try {
		const task = runtime.start("printf hi", process.cwd(), { notify: false });
		const result = await runtime.waitForExit(task.id, 5_000);
		assert.equal(result?.task.id, task.id);
		assert.equal(result?.task.status, "completed");
		assert.equal(result?.output, "hi");
		await delay(100);
		assert.equal(events.length, 0);
		assert.equal(runtime.get(task.id)?.notify, false);
		assert.ok(runtime.discard(task.id));
		assert.equal(runtime.get(task.id), undefined);
		assert.equal(result?.task.logFile, null);
	} finally {
		runtime.shutdown("quit");
	}
});

test("waitForExit times out, then promotion restores normal notifications", async () => {
	const { runtime, events, states } = createHarness();
	try {
		const task = runtime.start("sleep 0.3; pwd", process.cwd(), { notify: false });
		assert.equal(await runtime.waitForExit(task.id, 50), null);
		assert.equal(runtime.get(task.id)?.status, "running");
		assert.deepEqual(states, []);
		assert.ok(runtime.promote(task.id));
		assert.deepEqual(states, [[task.id]]);
		assert.ok(!runtime.discard(task.id));
		await waitFor(() => events.some((event) => event.type === "exit" && event.task.id === task.id));
		assert.deepEqual(states, [[task.id], []]);
	} finally {
		runtime.shutdown("quit");
	}
});

test("promoting an already finished quiet task emits the exit event late", async () => {
	const { runtime, events } = createHarness();
	try {
		const task = runtime.start("exit 0", process.cwd(), { notify: false });
		await waitFor(() => runtime.get(task.id)?.status === "completed");
		assert.equal(events.length, 0);
		assert.ok(runtime.promote(task.id));
		assert.equal(events.filter((event) => event.type === "exit").length, 1);
	} finally {
		runtime.shutdown("quit");
	}
});
