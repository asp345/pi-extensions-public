import { randomUUID } from "node:crypto";
import type { CustomEntry, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isRecord } from "../shared/json.ts";

export const GOAL_STATUS_EVENT = "goal:status";
export const GOAL_STATE_ENTRY = "goal-state";
export const MAX_OBJECTIVE = 4_000;

type GoalStatus = "active" | "paused" | "blocked";

export interface GoalState {
	id: string;
	objective: string;
	status: GoalStatus;
	automaticTurns: number;
	noProgressTurns: number;
	lastOutput?: string;
	nudgeSent: boolean;
	blockWarned: boolean;
	waiting?: boolean;
}

export function createGoal(objective: string, id: string = randomUUID()): GoalState {
	return {
		id,
		objective,
		status: "active",
		automaticTurns: 0,
		noProgressTurns: 0,
		nudgeSent: false,
		blockWarned: false,
	};
}

export function loadGoal(ctx: ExtensionContext): GoalState | undefined {
	const entry = ctx.sessionManager
		.getBranch()
		.findLast((item): item is CustomEntry => item.type === "custom" && item.customType === GOAL_STATE_ENTRY);
	return parseState(entry?.data);
}

export function rejection(goal: GoalState | undefined, requestedId: string) {
	if (!goal) return "no active goal";
	if (!requestedId) return "missing goal_id";
	if (requestedId !== goal.id) return "goal_id does not match the active goal";
	if (goal.status !== "active") return `goal is ${goal.status}, not active`;
	return undefined;
}

function parseState(value: unknown): GoalState | undefined {
	if (!isRecord(value)) return undefined;
	const raw = value.goal;
	if (!isRecord(raw)) return undefined;

	const objective = typeof raw.objective === "string" ? raw.objective : undefined;
	if (typeof raw.id !== "string" || !raw.id.trim() || !objective?.trim() || objective.length > MAX_OBJECTIVE) {
		return undefined;
	}

	const status = raw.status;
	if (status !== "active" && status !== "paused" && status !== "blocked") return undefined;
	return {
		id: raw.id,
		objective,
		status,
		automaticTurns: safeCounter(raw.automaticTurns),
		noProgressTurns: safeCounter(raw.noProgressTurns),
		lastOutput: typeof raw.lastOutput === "string" ? raw.lastOutput : undefined,
		nudgeSent: raw.nudgeSent === true,
		blockWarned: raw.blockWarned === true,
		waiting: raw.waiting === true ? true : undefined,
	};
}

function safeCounter(value: unknown) {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}
