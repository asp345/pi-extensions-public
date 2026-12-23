import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { onRunningTasks } from "../background-tasks/events.ts";
import { StringEnum } from "../shared/schema.ts";
import { onRunningAgents } from "../subagents/events.ts";
import { type GoalContext, GoalRuntime } from "./runtime.ts";
import { createGoal, type GoalState, loadGoal, MAX_OBJECTIVE, rejection } from "./state.ts";

const MAX_REASON = 1_000;
const MAX_EVIDENCE = 4_000;
const WAIT_REASON = "Say what result you need and why you cannot make progress without it.";
const BLOCK_RECONSIDER_GUIDANCE =
	'Check other approaches and complete any remaining unblocked work. If the external blocker persists, call goal again with action="blocked", the reason and verified evidence.';
const SUBCOMMANDS = ["status", "pause", "resume", "clear"];

export default function goalExtension(pi: ExtensionAPI) {
	const runtime = new GoalRuntime(pi);
	let activeContext: GoalContext | undefined;

	pi.registerTool({
		name: "goal",
		label: "Goal",
		description:
			'Update the active /goal. Use "complete" with a summary after verifying all work. Use "blocked" with reason and evidence for external blockers after trying alternatives. Call "wait" with no other tool calls and with reason only when no further progress is possible without a running task or subagent result. Results resume the goal automatically; heartbeats keep the goal waiting. Do not poll, duplicate delegated work, or invent work.',
		parameters: Type.Object({
			action: StringEnum(["complete", "blocked", "wait"]),
			goal_id: Type.String({ description: "Exact ID from the active /goal prompt." }),
			summary: Type.Optional(Type.String()),
			reason: Type.Optional(
				Type.String({
					minLength: 1,
					maxLength: MAX_REASON,
					description: `Required for "blocked" and "wait". For "wait": ${WAIT_REASON}`,
				}),
			),
			evidence: Type.Optional(Type.String({ minLength: 1, maxLength: MAX_EVIDENCE })),
		}),
		async execute(_id, params, _signal, _update, ctx) {
			const requestedId = params.goal_id.trim();
			const rejected = rejection(runtime.goal, requestedId);
			if (rejected) return rejectedResult(rejected, requestedId);

			const reason = params.reason?.trim();
			if (params.action === "wait") {
				if (!reason) return rejectedResult(`wait requires reason. ${WAIT_REASON}`, requestedId);
				if (!runtime.isSoleToolCall()) return rejectedResult('call "wait" with no other tool calls', requestedId);
				if (!runtime.wait()) return rejectedResult("wait requires a running background task or subagent", requestedId);
				return {
					content: [{ type: "text", text: "Waiting for a background task or subagent update." }],
					details: { goal_id: requestedId, reason },
					terminate: true,
				};
			}

			if (params.action === "complete") {
				const summary = params.summary?.trim();
				if (!summary) return rejectedResult("complete requires a summary", requestedId);
				const objective = runtime.goal?.objective ?? "";
				runtime.setGoal(undefined);
				ctx.ui.notify(`Goal complete: ${safeText(objective, 160)}`, "info");
				return {
					content: [{ type: "text", text: `Goal complete: ${summary}` }],
					details: { goal_id: requestedId, summary },
					terminate: true,
				};
			}

			const evidence = params.evidence?.trim();
			if (!reason || !evidence) return rejectedResult("blocked requires a reason and evidence", requestedId);

			if (!runtime.confirmBlock()) {
				return {
					content: [{ type: "text", text: BLOCK_RECONSIDER_GUIDANCE }],
					details: { goal_id: requestedId, reason, evidence, confirmed: false },
				};
			}

			runtime.halt("blocked");
			ctx.ui.notify(`Goal blocked: ${safeText(reason, 160)}`, "warning");
			return {
				content: [{ type: "text", text: `Goal blocked: ${reason}` }],
				details: {
					goal_id: requestedId,
					reason,
					evidence,
				},
				terminate: true,
			};
		},
	});

	pi.registerCommand("goal", {
		description: "Start, show, pause, resume, or clear one completion goal",
		getArgumentCompletions: (prefix) => {
			const typed = prefix.trim();
			// While the menu is open, Enter applies the selected completion instead of submitting.
			if (SUBCOMMANDS.includes(typed)) return null;
			const options = SUBCOMMANDS.filter((item) => item.startsWith(typed));
			return options.length ? options.map((value) => ({ value, label: value })) : null;
		},
		handler: async (args, ctx) => {
			const input = args.trim();
			if (!input || input === "status") {
				showGoal(runtime.goal, ctx);
				return;
			}
			if (input === "pause") {
				if (!runtime.pause(ctx)) ctx.ui.notify("No active goal to pause.", "warning");
				return;
			}
			if (input === "resume") {
				const current = runtime.goal;
				if (!current || (current.status !== "paused" && current.status !== "blocked")) {
					ctx.ui.notify("No paused or blocked goal to resume.", "warning");
					return;
				}
				runtime.setGoal(createGoal(current.objective, current.id));
				runtime.startPrompt(ctx);
				ctx.ui.notify(`Goal resumed: ${safeText(current.objective, 160)}`, "info");
				return;
			}
			if (input === "clear") {
				const objective = runtime.goal?.objective;
				runtime.setGoal(undefined);
				ctx.ui.notify(objective ? `Goal cleared: ${safeText(objective, 160)}` : "No goal is set.", "info");
				return;
			}
			if (SUBCOMMANDS.some((command) => input.startsWith(`${command} `))) {
				ctx.ui.notify(`Usage: /goal ${input.split(/\s/u, 1)[0]}`, "warning");
				return;
			}
			if (input.length > MAX_OBJECTIVE) {
				ctx.ui.notify(`Goal objective is too long (${input.length}/${MAX_OBJECTIVE}).`, "warning");
				return;
			}
			if (runtime.goal) {
				const replace = await ctx.ui.confirm(
					"Replace goal?",
					`Current: ${safeText(runtime.goal.objective, MAX_OBJECTIVE)}\n\nNew: ${safeText(input, MAX_OBJECTIVE)}`,
				);
				if (!replace) return;
			}
			runtime.setGoal(createGoal(input));
			runtime.startPrompt(ctx);
			ctx.ui.notify(`Goal started: ${safeText(input, 160)}`, "info");
		},
	});

	onRunningTasks(pi.events, (ids, stoppedByUser) =>
		runtime.setRunningWork("background-tasks", ids, activeContext, stoppedByUser),
	);
	onRunningAgents(pi.events, (ids) => runtime.setRunningWork("subagents", ids, activeContext));

	pi.on("session_start", (_event, ctx) => {
		activeContext = ctx;
		runtime.restoreGoal(loadGoal(ctx));
	});
	// Pi has no post-session_start event; resources_discover runs after all async session_start handlers finish.
	pi.on("resources_discover", (event, ctx) => {
		activeContext = ctx;
		if (event.reason === "reload") void runtime.settleAfterContextChange(ctx);
		else runtime.settled(ctx);
	});
	pi.on("session_tree", (_event, ctx) => {
		runtime.restoreGoal(loadGoal(ctx));
		void runtime.settleAfterContextChange(ctx);
	});
	pi.on("session_shutdown", () => {
		runtime.shutdown();
		activeContext = undefined;
	});
	pi.on("input", (event) => {
		if (event.source !== "extension") runtime.manualInput();
	});
	pi.on("before_agent_start", (event) => {
		runtime.beforeAgentStart(event.messageType === "custom" ? event.message : undefined);
	});
	pi.on("context_with_system", (event) => runtime.handleWaitingUpdates(event.messages));
	pi.on("tool_call", (event) => runtime.markToolCall(event.toolName, event.input));
	pi.on("message_end", (event) => runtime.recordMessage(event.message));
	pi.on("agent_end", (event) => runtime.finishAgent(event.messages));
	pi.on("agent_settled", (_event, ctx) => runtime.settled(ctx));
	const afterCompaction = (event: { reason: string }, ctx: GoalContext) => {
		if (event.reason === "manual") void runtime.settleAfterContextChange(ctx);
	};
	pi.on("session_compact", afterCompaction);
	pi.on("session_compact_failed", afterCompaction);
}

function showGoal(goal: GoalState | undefined, ctx: GoalContext) {
	ctx.ui.notify(
		goal
			? `Goal: ${safeText(goal.objective, MAX_OBJECTIVE)}\nStatus: ${goal.status}\nGoal ID: ${goal.id}\nAutomatic turns: ${goal.automaticTurns} (unlimited)`
			: "Usage: /goal <objective>\nNo goal is currently set.",
		"info",
	);
}

function rejectedResult(reason: string, goalId: string) {
	const text = `Goal update rejected: ${reason}.`;
	return { content: [{ type: "text" as const, text }], details: { goal_id: goalId }, isError: true };
}

function safeText(value: string, limit: number) {
	const text = value
		.replace(/\p{Cc}/gu, " ")
		.replace(/\s+/gu, " ")
		.trim();
	return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}
