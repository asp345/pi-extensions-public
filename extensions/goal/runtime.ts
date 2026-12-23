import { createHash } from "node:crypto";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { BACKGROUND_TASK_MESSAGE } from "../background-tasks/events.ts";
import { isRecord, record } from "../shared/json.ts";
import { SUBAGENT_MESSAGE, SUBAGENT_NOTICE } from "../subagents/events.ts";
import { GOAL_STATE_ENTRY, GOAL_STATUS_EVENT, type GoalState } from "./state.ts";

const MAX_NO_PROGRESS_TURNS = 3;
const NUDGE_NO_PROGRESS_TURNS = 2;
const NUDGE_PROMPT =
	'You have made no progress across the last 2 automatic goal runs. Use tools to advance the objective, or call goal with action="wait" and reason if running tasks or subagents block further progress. For external blockers, call goal with action="blocked". Once verified, call goal with action="complete".';
const SUBAGENT_CHECK_IN_MS = 15 * 60_000;
const GOAL_MESSAGE = "goal";
const CHECK_IN_PROMPT =
	"The goal is still waiting. Check progress and intervene only if needed. Otherwise end the turn. The goal will keep waiting automatically.";

interface GoalMessageDetails {
	kind: "start" | "continue" | "check-in";
}

function finalAssistant(messages: readonly unknown[]): { stopReason?: string } | undefined {
	return messages.findLast(
		(message): message is { stopReason?: string } => isRecord(message) && message.role === "assistant",
	);
}

function assistantText(messages: readonly unknown[]) {
	const text: string[] = [];
	for (const message of messages) {
		if (!isRecord(message) || message.role !== "assistant" || !Array.isArray(message.content)) continue;
		for (const part of message.content) {
			if (isRecord(part) && part.type === "text" && typeof part.text === "string") text.push(part.text);
		}
	}
	return text.join("\n").normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
}

type WorkSource = "background-tasks" | "subagents";

export interface GoalContext {
	isIdle: () => boolean;
	hasPendingMessages: () => boolean;
	ui: {
		notify: (message: string, level?: "info" | "warning" | "error") => void;
	};
}

export class GoalRuntime {
	goal?: GoalState;
	private readonly pi: ExtensionAPI;
	private pending?: "start" | "continue";
	private waiting = false;
	private restoring = false;
	private workCheckInDue = false;
	private workCheckInTimer?: ReturnType<typeof setInterval>;
	private currentRunAutomatic = false;
	private currentRunTools: "none" | "status" | "work" = "none";
	private batchToolCount = 0;
	private readonly runningWork = new Set<WorkSource>();
	private settleFailure?: "aborted" | "error";

	constructor(pi: ExtensionAPI) {
		this.pi = pi;
	}

	private persist() {
		this.pi.appendEntry(GOAL_STATE_ENTRY, { goal: this.goal ? { ...this.goal } : null });
	}

	setGoal(goal: GoalState | undefined) {
		this.resetGoal(goal);
		this.persist();
	}

	startPrompt(ctx: GoalContext) {
		const goal = this.goal;
		if (goal?.status !== "active") return;
		this.pending = "start";
		this.settled(ctx);
	}

	restoreGoal(goal: GoalState | undefined) {
		this.resetGoal(goal);
		if (goal?.status !== "active") return;
		this.pending = "continue";
		if (goal.waiting === true) {
			this.waiting = true;
			this.restoring = true;
		}
	}

	beforeAgentStart(message?: { customType: string; details?: unknown }) {
		this.currentRunAutomatic = false;
		this.currentRunTools = "none";
		this.batchToolCount = 0;
		if (message?.customType !== GOAL_MESSAGE) return;
		this.pending = undefined;
		this.currentRunAutomatic = isRecord(message.details) && message.details.kind === "continue";
	}

	markToolCall(name: string, { action }: Record<string, unknown>) {
		if (this.currentRunTools === "work") return;
		const status =
			(name === "bg" && (action === "list" || action === "read")) ||
			(name === "subagent" && action === "list") ||
			(name === "goal" && action === "wait");
		this.currentRunTools = status ? "status" : "work";
	}

	isSoleToolCall(): boolean {
		return this.batchToolCount <= 1;
	}

	wait() {
		if (this.goal?.status !== "active" || !this.runningWork.size) return false;
		this.waiting = true;
		if (!this.goal.waiting) {
			this.goal.waiting = true;
			this.persist();
		}
		return true;
	}

	handleWaitingUpdates(messages: AgentMessage[]) {
		if (!this.waiting) return;
		// Pi rebuilds the request after tool calls, so keep the heartbeat guidance through a status read.
		let heartbeat: Extract<AgentMessage, { role: "custom" }> | undefined;
		for (let i = messages.length - 1; i >= 0; i--) {
			const message = messages[i];
			if (message.role === "assistant" && message.stopReason !== "toolUse") break;
			if (message.role === "toolResult" && message.toolName === "goal") break;
			if (message.role === "user") return this.endWait();
			if (message.role !== "custom") continue;
			if (message.customType === SUBAGENT_MESSAGE || message.customType === SUBAGENT_NOTICE) return this.endWait();
			if (message.customType !== BACKGROUND_TASK_MESSAGE) continue;
			const type = record(record(message.details)?.event)?.type;
			if (type === "exit") return this.endWait();
			if (type === "running") heartbeat ??= message;
		}
		if (typeof heartbeat?.content === "string") heartbeat.content += `\n\n${CHECK_IN_PROMPT}`;
	}

	private clearWait(): boolean {
		this.waiting = false;
		this.restoring = false;
		this.clearWorkCheckIn();
		if (!this.goal?.waiting) return false;
		this.goal.waiting = undefined;
		return true;
	}

	private endWait() {
		if (this.clearWait()) this.persist();
	}

	setRunningWork(source: WorkSource, ids: readonly string[], ctx?: GoalContext, stoppedByUser = false) {
		if (ids.length) this.runningWork.add(source);
		else this.runningWork.delete(source);
		if (!this.waiting || this.restoring) return;
		if (!this.runningWork.size) {
			if (stoppedByUser) {
				if (ctx) this.pause(ctx, "background task stopped by user");
				else {
					this.endWait();
					this.pending = undefined;
				}
				return;
			}
			this.endWait();
			if (ctx) this.settled(ctx);
		} else if (!this.runningWork.has("subagents")) {
			this.clearWorkCheckIn();
		} else if (ctx) {
			this.scheduleSubagentCheckIn(ctx);
		}
	}

	finishAgent(messages: readonly unknown[]) {
		const goal = this.goal;
		if (goal?.status !== "active") return;
		const assistant = finalAssistant(messages);
		if (assistant?.stopReason === "aborted" || assistant?.stopReason === "error") {
			this.settleFailure = assistant.stopReason;
			this.pending = undefined;
			return;
		}
		this.settleFailure = undefined;
		if (this.waiting) {
			this.pending ??= "continue";
			return;
		}
		if (this.currentRunAutomatic && this.currentRunTools === "work") {
			if (goal.noProgressTurns || goal.lastOutput || goal.nudgeSent) {
				goal.noProgressTurns = 0;
				goal.lastOutput = undefined;
				goal.nudgeSent = false;
				this.persist();
			}
		} else if (this.currentRunAutomatic) {
			const fingerprint =
				this.currentRunTools === "status"
					? "status"
					: createHash("sha256").update(assistantText(messages)).digest("hex");
			goal.noProgressTurns = goal.lastOutput === fingerprint ? goal.noProgressTurns + 1 : 1;
			if (goal.nudgeSent) goal.noProgressTurns = MAX_NO_PROGRESS_TURNS;
			goal.lastOutput = fingerprint;
			this.persist();
		}
		this.pending ??= "continue";
	}

	settled(ctx: GoalContext) {
		this.restoring = false;
		const goal = this.goal;
		if (goal?.status !== "active") return;
		if (this.settleFailure) {
			const failure = this.settleFailure;
			this.settleFailure = undefined;
			this.pause(ctx, `agent ${failure}`);
			return;
		}
		if (goal.noProgressTurns >= MAX_NO_PROGRESS_TURNS) {
			this.pause(ctx, `no progress across ${MAX_NO_PROGRESS_TURNS} automatic runs`);
			return;
		}
		if (this.waiting) {
			if (!this.runningWork.size) {
				this.endWait();
			} else {
				this.scheduleSubagentCheckIn(ctx);
				if (this.workCheckInDue && ctx.isIdle() && !ctx.hasPendingMessages()) {
					this.workCheckInDue = false;
					this.sendGoalMessage("check-in", `Check on the running subagents. ${CHECK_IN_PROMPT}`);
				}
				return;
			}
		}
		if (!this.pending || !ctx.isIdle() || ctx.hasPendingMessages()) return;
		const start = this.pending === "start";
		if (!start && goal.noProgressTurns >= NUDGE_NO_PROGRESS_TURNS && !goal.nudgeSent) {
			goal.nudgeSent = true;
			this.persist();
			this.sendGoalMessage("continue", NUDGE_PROMPT);
			return;
		}
		this.sendGoalMessage(this.pending, "Work on the active /goal until it is complete.");
	}

	async settleAfterContextChange(ctx: GoalContext) {
		const goal = this.goal;
		await new Promise<void>((resolve) => setImmediate(resolve));
		if (this.goal === goal) this.settled(ctx);
	}

	pause(ctx: GoalContext, reason = "paused by user") {
		if (this.goal?.status !== "active") return false;
		this.halt("paused");
		ctx.ui.notify(`Goal paused: ${reason}. Run /goal resume to continue.`, "warning");
		return true;
	}

	confirmBlock(): boolean {
		const goal = this.goal;
		if (!goal) return false;
		if (goal.blockWarned) return true;
		goal.blockWarned = true;
		this.persist();
		return false;
	}

	halt(status: "paused" | "blocked") {
		const goal = this.goal;
		if (!goal) return;
		this.cancelContinuation();
		goal.status = status;
		this.persist();
		this.pi.events.emit(GOAL_STATUS_EVENT, status);
	}

	recordMessage(message: unknown) {
		if (!isRecord(message) || message.role !== "assistant") return;
		this.batchToolCount = Array.isArray(message.content)
			? message.content.filter((part) => isRecord(part) && part.type === "toolCall").length
			: 0;
		const goal = this.goal;
		if (goal?.status !== "active" || !this.currentRunAutomatic) return;
		if (message.stopReason !== "aborted") {
			goal.automaticTurns += 1;
			this.persist();
		}
	}

	manualInput() {
		this.currentRunAutomatic = false;
		this.cancelContinuation(true);
	}

	private cancelContinuation(resetSafety = false) {
		let changed = this.clearWait();
		this.pending = undefined;
		this.settleFailure = undefined;
		if (resetSafety && this.goal?.status === "active") {
			const { automaticTurns, noProgressTurns, lastOutput, nudgeSent, blockWarned } = this.goal;
			if (automaticTurns || noProgressTurns || lastOutput || nudgeSent || blockWarned) {
				this.goal.automaticTurns = 0;
				this.goal.noProgressTurns = 0;
				this.goal.lastOutput = undefined;
				this.goal.nudgeSent = false;
				this.goal.blockWarned = false;
				changed = true;
			}
		}
		if (changed) this.persist();
	}

	shutdown() {
		this.resetGoal(undefined);
	}

	private resetGoal(goal: GoalState | undefined) {
		this.waiting = false;
		this.restoring = false;
		this.clearWorkCheckIn();
		this.pending = undefined;
		this.settleFailure = undefined;
		this.currentRunAutomatic = false;
		this.currentRunTools = "none";
		this.batchToolCount = 0;
		this.goal = goal;
		this.pi.events.emit(GOAL_STATUS_EVENT, goal?.status);
	}

	private scheduleSubagentCheckIn(ctx: GoalContext) {
		if (this.workCheckInTimer || !this.runningWork.has("subagents")) return;
		this.workCheckInTimer = setInterval(() => {
			this.workCheckInDue = true;
			this.settled(ctx);
		}, SUBAGENT_CHECK_IN_MS);
		this.workCheckInTimer.unref?.();
	}

	private clearWorkCheckIn() {
		clearInterval(this.workCheckInTimer);
		this.workCheckInTimer = undefined;
		this.workCheckInDue = false;
	}

	private sendGoalMessage(kind: GoalMessageDetails["kind"], text: string): void {
		const goal = this.goal;
		if (goal?.status !== "active") return;
		if (kind !== "check-in" && this.runningWork.size) {
			text +=
				" Do any other work that helps reach the goal earlier without waiting for running background tasks or subagents. Do not poll, repeat delegated work, or invent work.";
		}
		this.pi.sendMessage<GoalMessageDetails>(
			{
				customType: GOAL_MESSAGE,
				content: `${text}\n\nGoal ID: ${goal.id}\nObjective: ${goal.objective}`,
				display: true,
				details: { kind },
			},
			{ triggerTurn: true },
		);
		this.pending ??= "continue";
	}
}
