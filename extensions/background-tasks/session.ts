import {
	AgentSession,
	type ExtensionAPI,
	type ExtensionContext,
	type ExtensionToolContext,
	type SessionShutdownEvent,
} from "@earendil-works/pi-coding-agent";
import { BACKGROUND_TASKS_STATE_EVENT } from "./events.ts";
import { BackgroundRuntime, type TaskEvent } from "./runtime.ts";
import { BackgroundUI, taskMessage } from "./ui.ts";

type Manager = ExtensionContext["sessionManager"];
type Sessions = WeakMap<Manager, BackgroundSession>;
const SESSIONS = Symbol.for("background-tasks:sessions");

function installReloadPatch(): Sessions {
	const prototype = AgentSession.prototype;
	const installed = Reflect.get(prototype, SESSIONS) as Sessions | undefined;
	if (installed) return installed;
	const sessions: Sessions = new WeakMap();
	const reload = prototype.reload;
	prototype.reload = async function (...args) {
		const session = sessions.get(this.sessionManager);
		try {
			await reload.apply(this, args);
		} finally {
			await session?.finishReload(this, sessions);
		}
	};
	Reflect.set(prototype, SESSIONS, sessions);
	return sessions;
}

export class BackgroundSession {
	readonly codemodeCalls = new Set<string>();
	readonly pending: TaskEvent[] = [];
	bindings?: { pi: ExtensionAPI; ui: BackgroundUI };
	private runner?: AgentSession["extensionRunner"];
	private reload?: {
		ready: PromiseWithResolvers<void>;
		tools: ReturnType<ExtensionAPI["getAllTools"]>;
		entries: { type: string; data: unknown }[];
	};
	runtime = new BackgroundRuntime(
		(event) => {
			const ui = this.reload ? undefined : this.bindings?.ui;
			if (!ui && event.type === "running") return;
			const heartbeat = this.pending.findIndex((item) => item.type === "running" && item.task.id === event.task.id);
			if (heartbeat >= 0) this.pending.splice(heartbeat, 1);
			if (ui) ui.handleEvent(event);
			else this.pending.push(event);
		},
		(runningTaskIds, stoppedByUser) =>
			this.bindings?.pi.events.emit(BACKGROUND_TASKS_STATE_EVENT, {
				runningTaskIds,
				...(stoppedByUser ? { stoppedByUser: true } : {}),
			}),
	);

	getAllTools() {
		return this.bindings?.pi.getAllTools() ?? this.reload?.tools ?? [];
	}

	appendEntry(type: string, data: unknown): void {
		if (this.reload) this.reload.entries.push({ type, data });
		else this.bindings?.pi.appendEntry(type, data);
	}

	toolContext(id: string, signal: AbortSignal, ctx: ExtensionToolContext): ExtensionToolContext {
		const session = this;
		const tools = ctx.tools;
		const current = () => session.runner?.createToolContext(id, signal) ?? ctx;
		return {
			...ctx,
			get tools() {
				return session.reload ? tools : current().tools;
			},
			async executeTool(name, args, options) {
				while (session.reload) await session.reload.ready.promise;
				signal.throwIfAborted();
				return current().executeTool(name, args, options);
			},
		};
	}

	detach(): void {
		this.reload = { ready: Promise.withResolvers(), tools: this.getAllTools(), entries: [] };
		this.bindings = undefined;
		this.runner = undefined;
	}

	async finishReload(host: AgentSession, sessions: Sessions): Promise<void> {
		if (!this.reload) return;
		const { ready, entries } = this.reload;
		this.reload = undefined;
		ready.resolve();
		if (this.bindings) {
			this.runner = host.extensionRunner;
			for (const { type, data } of entries) this.bindings.pi.appendEntry(type, data);
			this.bindings.ui.resume();
			return;
		}
		// A failed reload or a removed extension leaves no owner for the running tasks.
		sessions.delete(host.sessionManager);
		this.runtime.shutdown("reload");
		for (const event of this.pending.splice(0)) {
			await host.sendCustomMessage(taskMessage(event), { triggerTurn: false });
		}
	}
}

export function attachSession(pi: ExtensionAPI, ctx: ExtensionContext): BackgroundSession {
	const sessions = installReloadPatch();
	let session = sessions.get(ctx.sessionManager);
	if (session) session.runtime = BackgroundRuntime.reload(session.runtime);
	else {
		session = new BackgroundSession();
		sessions.set(ctx.sessionManager, session);
	}
	const { runtime } = session;
	const ui = new BackgroundUI(pi, runtime, ctx, session.pending);
	session.bindings = { pi, ui };
	pi.events.emit(BACKGROUND_TASKS_STATE_EVENT, { runningTaskIds: runtime.runningNotifiedTaskIds() });
	return session;
}

export function shutdownSession(ctx: ExtensionContext, reason: SessionShutdownEvent["reason"]): void {
	const sessions = installReloadPatch();
	const session = sessions.get(ctx.sessionManager);
	if (!session) return;
	if (reason === "reload") session.detach();
	else {
		sessions.delete(ctx.sessionManager);
		session.bindings?.ui.close();
		session.runtime.shutdown(reason);
	}
}
