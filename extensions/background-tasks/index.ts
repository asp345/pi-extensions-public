import type { AgentToolResult, BoundaryResult, BoundaryState, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { StringEnum } from "../shared/schema.ts";
import { registerHybridBash } from "./bash.ts";
import { registerHybridCodemode } from "./codemode.ts";
import { BACKGROUND_TASK_MESSAGE, BG_SHORTCUT } from "./events.ts";
import { ForegroundTasks } from "./handoff.ts";
import { taskLine, taskStatus, visibleTasks } from "./render.ts";
import { tail } from "./runtime.ts";
import { attachSession, type BackgroundSession, shutdownSession } from "./session.ts";
import { renderTaskEvent } from "./ui.ts";

const NO_MATCH = "No background task matched that id.";

function result(text: string, isError = false): AgentToolResult<unknown> {
	return { content: [{ type: "text", text: tail(text, 8_000) }], details: {}, isError };
}

export default function backgroundTasks(pi: ExtensionAPI): void {
	let session: BackgroundSession;
	const requireSession = () => session;
	const currentUI = () => session?.bindings?.ui;
	pi.on("session_start", (_event, ctx) => {
		session = attachSession(pi, ctx);
	});
	const foreground = new ForegroundTasks(pi, requireSession);
	registerHybridBash(pi, foreground);
	registerHybridCodemode(pi, foreground);

	pi.registerMessageRenderer(BACKGROUND_TASK_MESSAGE, renderTaskEvent);
	const deliverAtBoundary = (event: BoundaryState): BoundaryResult | undefined => {
		const entries = currentUI()?.takeEntries();
		if (!entries?.length) return undefined;
		return { entries: [...event.entries, ...entries], continue: true };
	};
	pi.on("turn_end", deliverAtBoundary);
	pi.on("agent_before_settle", deliverAtBoundary);
	pi.on("agent_settled", (event) => currentUI()?.flush(!event.aborted));
	const afterCompaction = (event: { reason: string; aborted?: boolean }) => {
		const ui = currentUI();
		if (event.reason !== "manual" || !ui || !session.pending.length) return;
		// Pi clears the manual compaction flag after the session_compact handlers return.
		setImmediate(() => {
			if (currentUI() === ui) ui.resume(!event.aborted);
		});
	};
	pi.on("session_compact", afterCompaction);
	pi.on("session_compact_failed", afterCompaction);
	pi.on("session_shutdown", (event, ctx) => shutdownSession(ctx, event.reason));

	pi.registerTool({
		name: "bg",
		label: "Background Task",
		description: "Manage background tasks. Read and stop require an id. Clear removes finished tasks and their logs.",
		promptSnippet: "Manage background tasks",
		promptGuidelines: ["List or read tasks only when you need status or output before completion."],
		parameters: Type.Object({
			action: StringEnum(["list", "read", "stop", "clear"]),
			id: Type.Optional(Type.String()),
		}),
		async execute(_callId, params) {
			const { runtime } = requireSession();
			if (params.action === "list") {
				const tasks = visibleTasks(runtime).slice(0, 50);
				return result(tasks.length ? tasks.map(taskLine).join("\n") : "No background tasks.");
			}
			if (params.action === "clear") return result(`Removed ${runtime.clear()} finished background task(s).`);
			const id = params.id?.trim();
			if (!id) return result(`id is required for action=${params.action}.`, true);
			if (params.action === "read") {
				const output = runtime.read(id);
				if (output === undefined) return result(NO_MATCH, true);
				return { content: [{ type: "text", text: output || "(empty)" }], details: {} };
			}
			const task = runtime.get(id);
			if (!task) return result(NO_MATCH, true);
			return result(
				runtime.stop(task.id, "agent") ? `Stopping ${task.id}.` : `${task.id} is not running: ${taskStatus(task)}.`,
			);
		},
	});

	pi.registerShortcut(BG_SHORTCUT, {
		description: "Open the background-task dashboard",
		handler: (ctx) => currentUI()?.open(ctx),
	});
}
