import assert from "node:assert/strict";
import { test } from "node:test";
import { createEventBus } from "@earendil-works/pi-coding-agent";
import { BACKGROUND_TASKS_STATE_EVENT, onRunningTasks } from "./events.ts";

function receive(data: unknown) {
	const events = createEventBus();
	let received: string[] | undefined;
	onRunningTasks(events, (ids) => {
		received = ids;
	});
	events.emit(BACKGROUND_TASKS_STATE_EVENT, data);
	return received;
}

test("parses valid running background task IDs", () => {
	const ids = ["bg-sh-a1b2c3", "bg-cm-d4e5f6"];
	assert.deepEqual(receive({ runningTaskIds: [...ids, ids[0]] }), ids);
});

test("rejects malformed background task state", () => {
	for (const value of [
		undefined,
		{ runningTaskIds: "bg-sh-a1b2c3" },
		{ runningTaskIds: ["bg-sh-a1b2c3", 2] },
		{ runningTaskIds: [""] },
	]) {
		assert.equal(receive(value), undefined);
	}
});
