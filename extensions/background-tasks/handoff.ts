import type { AgentToolResult, AgentToolUpdateCallback, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { HandoffDetails } from "./events.ts";
import type { TaskSnapshot } from "./runtime.ts";
import type { BackgroundSession } from "./session.ts";

const HANDOFF_MS = 60_000;
const HANDOFF_SHORTCUT = "alt+h";

export function handoffResult(task: TaskSnapshot, status: string, output?: string): AgentToolResult<HandoffDetails> {
	const message = `${status}. Completion is delivered automatically. For early output, use bg with action="read" and id="${task.id}".`;
	return {
		content: [{ type: "text", text: output ? `${output}\n\n${message}` : message }],
		...(task.type === "bash" ? { structuredContent: { id: task.id, pid: task.pid } } : {}),
		details: { backgroundTaskId: task.id, backgroundTaskType: task.type },
	};
}

export class ForegroundTasks {
	readonly session: () => BackgroundSession;
	private readonly foreground = new Map<string, AbortController>();

	constructor(pi: ExtensionAPI, session: () => BackgroundSession) {
		this.session = session;
		pi.registerShortcut(HANDOFF_SHORTCUT, {
			description: "Move the most recent foreground bash command or codemode script to the background",
			handler: async (ctx) => {
				for (const [id, controller] of [...this.foreground.entries()].reverse()) {
					if (controller.signal.aborted || session().runtime.get(id)?.status !== "running") continue;
					controller.abort();
					ctx.ui.notify(`Moving ${id} to the background.`, "info");
					return;
				}
			},
		});
	}

	insideCodemode(toolCallId: string): boolean {
		return [...this.session().codemodeCalls].some((id) => toolCallId.startsWith(`${id}/`));
	}

	async run<TDetails>(
		start: (onUpdate: AgentToolUpdateCallback<TDetails>) => TaskSnapshot,
		options: {
			signal: AbortSignal | undefined;
			onUpdate?: AgentToolUpdateCallback<TDetails>;
			keepLog?: boolean;
			onAbort?: (task: TaskSnapshot) => Promise<never>;
			missingResult: string;
		},
	): Promise<AgentToolResult<TDetails | HandoffDetails>> {
		const { runtime } = this.session();
		let inForeground = true;
		const task = start((result) => {
			if (inForeground) options.onUpdate?.(result);
		});
		const handoff = new AbortController();
		this.foreground.set(task.id, handoff);
		try {
			const done = await runtime.waitForExit(task.id, HANDOFF_MS, options.signal, handoff.signal);
			if (done?.result) return done.result as AgentToolResult<TDetails>;
			if (options.signal?.aborted) {
				if (options.onAbort) return await options.onAbort(task);
				throw new Error("aborted");
			}
			if (done) throw new Error(options.missingResult);
			if (!runtime.promote(task.id)) throw new Error(`Cannot hand off task ${task.id}.`);
			const reason = handoff.signal.aborted
				? `Handoff requested with ${HANDOFF_SHORTCUT}`
				: "Still running after 1 minute";
			return handoffResult(task, `${reason}; moved to background task ${task.id}`, runtime.read(task.id)?.trimEnd());
		} finally {
			this.foreground.delete(task.id);
			inForeground = false;
			runtime.discard(task.id, { keepLog: options.keepLog });
		}
	}
}
