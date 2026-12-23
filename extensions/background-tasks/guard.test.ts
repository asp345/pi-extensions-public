import assert from "node:assert/strict";
import { test } from "node:test";
import { commandBlockReason } from "./guard.ts";

const BLOCKED = (command: string): void => {
	assert.ok(commandBlockReason(command), `expected block: ${command}`);
};

const ALLOWED = (command: string): void => {
	assert.equal(commandBlockReason(command), null, `expected allow: ${command}`);
};

test("blocks long and unknown sleeps", () => {
	BLOCKED("sleep 60.001; pwd");
	BLOCKED("sleep $N; pwd");
	ALLOWED("sleep 60; pwd");
	ALLOWED("sleep 1m; pwd");
});

test("blocks nested sleeps", () => {
	ALLOWED("sleep 30 && pwd && sleep 30");
	BLOCKED("sleep 30 && pwd && sleep 31");
	BLOCKED("echo $(sleep 61)");
	BLOCKED("if true; then sleep 61; fi");
});

test("allows quoted sleep text and blocks waits with fixed output", () => {
	ALLOWED('echo "sleep 10"');
	BLOCKED("sleep -- 20; echo ok");
});
