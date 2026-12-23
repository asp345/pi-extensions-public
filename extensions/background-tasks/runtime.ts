import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { unlinkSync } from "node:fs";
import { constants as osConstants } from "node:os";
import { contentText } from "@earendil-works/pi-ai";
import {
	type AgentToolResult,
	type AgentToolUpdateCallback,
	type BashToolDetails,
	type BashToolOptions,
	createBashToolDefinition,
	type ExtensionContext,
	type ExtensionToolContext,
	getShellConfig,
	type SessionShutdownEvent,
	SHELL_COMMAND_ENV_VAR,
} from "@earendil-works/pi-coding-agent";
import { errorMessage } from "../shared/format.ts";
import { commandBlockReason } from "./guard.ts";

type TaskStatus = "running" | "completed" | "failed" | "stopped";
type ShutdownReason = SessionShutdownEvent["reason"];
type StopReason = "user" | "agent" | ShutdownReason;
type ShellOptions = Pick<BashToolOptions, "shellPath" | "commandPrefix" | "spawnHook">;

export interface TaskSnapshot {
	id: string;
	type: "bash" | "codemode";
	command: string;
	notify: boolean;
	cwd: string;
	pid: number | null;
	logFile: string | null;
	logError: string | null;
	startedAt: number;
	updatedAt: number;
	lastOutputAt: number | null;
	status: TaskStatus;
	exitCode: number | null;
	timedOut: boolean;
	stopReason: StopReason | null;
}

type TaskResult = AgentToolResult<unknown>;

export interface WaitResult {
	task: TaskSnapshot;
	output: string;
	result?: TaskResult;
}

export interface TaskEvent {
	type: "exit" | "running";
	task: TaskSnapshot;
	output: string;
	result?: Pick<TaskResult, "content">;
}

type ManagedTask = {
	info: TaskSnapshot;
	controller?: AbortController;
	result?: TaskResult;
	output: string;
	timers: {
		heartbeat?: ReturnType<typeof setTimeout>;
		timeout?: ReturnType<typeof setTimeout>;
		force?: ReturnType<typeof setTimeout>;
	};
	waiters: Set<(result: WaitResult) => void>;
};

const READ_LIMIT = 5_000;
const ALERT_LIMIT = 3_000;
const MINUTE_MS = 60_000;
const HEARTBEAT_MS = 30 * MINUTE_MS;
const MIN_HEARTBEAT_MS = 30_000;
const MAX_TIMER_MS = 2_147_483_647;
const MAX_HEARTBEAT_MINUTES = Math.floor(MAX_TIMER_MS / MINUTE_MS);
const TERMINATION_GRACE_MS = 2_000;

function resolveHeartbeatMs(heartbeat: number | undefined): number {
	if (heartbeat === undefined) return HEARTBEAT_MS;
	if (!Number.isFinite(heartbeat) || heartbeat <= 0) {
		throw new Error("Invalid heartbeat: must be a finite positive number of minutes");
	}
	const ms = heartbeat * MINUTE_MS;
	if (heartbeat > MAX_HEARTBEAT_MINUTES) {
		throw new Error(`Invalid heartbeat: maximum is ${MAX_HEARTBEAT_MINUTES} minutes`);
	}
	return Math.max(ms, MIN_HEARTBEAT_MS);
}

function resolveTimeoutMs(timeout: number | undefined): number | undefined {
	if (timeout === undefined) return undefined;
	if (!Number.isFinite(timeout) || timeout <= 0) {
		throw new Error("Invalid timeout: must be a finite number of seconds");
	}
	const timeoutMs = timeout * 1000;
	if (timeoutMs > MAX_TIMER_MS) {
		throw new Error(`Invalid timeout: maximum is ${MAX_TIMER_MS / 1000} seconds`);
	}
	return timeoutMs;
}

export function tail(text: string, limit = READ_LIMIT): string {
	if (text.length <= limit) return text;
	const lineStart = text.indexOf("\n", text.length - limit - 1) + 1;
	const start = lineStart > 0 && lineStart < text.length ? lineStart : text.length - limit;
	return `[...truncated]\n${text.slice(start)}`;
}

function snapshot(task: ManagedTask): TaskSnapshot {
	return { ...task.info };
}

function setOutput(task: ManagedTask, text: string): void {
	if (!text) return;
	task.output = text;
	task.info.updatedAt = task.info.lastOutputAt = Date.now();
}

function clearTaskTimeout(task: ManagedTask): void {
	if (task.timers.timeout) clearTimeout(task.timers.timeout);
	task.timers.timeout = undefined;
}

function clearAllTimers(task: ManagedTask): void {
	clearTimeout(task.timers.heartbeat);
	if (task.timers.force) clearTimeout(task.timers.force);
	clearTaskTimeout(task);
	task.timers.heartbeat = undefined;
	task.timers.force = undefined;
}

function runningLogNote(task: TaskSnapshot): string {
	if (task.logError !== null) return `\n\n[Could not save the full output: ${task.logError}]`;
	return task.logFile === null ? "" : `\n\n[Output log: ${task.logFile}]`;
}

function taskEvent(type: TaskEvent["type"], task: ManagedTask): TaskEvent {
	return {
		type,
		task: snapshot(task),
		output: type === "exit" && task.result ? "" : tail(task.output, ALERT_LIMIT),
		...(type === "exit" && task.result ? { result: { content: task.result.content } } : {}),
	};
}

export class BackgroundRuntime {
	private readonly tasks: Map<string, ManagedTask>;
	private readonly running: Set<string>;
	private readonly emit: (event: TaskEvent) => void;
	private readonly stateChanged: (runningTaskIds: readonly string[], stoppedByUser?: boolean) => void;

	constructor(
		emit: (event: TaskEvent) => void,
		stateChanged: (runningTaskIds: readonly string[], stoppedByUser?: boolean) => void,
		tasks = new Map<string, ManagedTask>(),
		running = new Set<string>(),
	) {
		this.tasks = tasks;
		this.running = running;
		this.emit = emit;
		this.stateChanged = stateChanged;
	}

	private newId(type: TaskSnapshot["type"]): string {
		const prefix = type === "bash" ? "bg-sh" : "bg-cm";
		let id: string;
		do id = `${prefix}-${randomBytes(3).toString("hex")}`;
		while (this.tasks.has(id));
		return id;
	}

	static reload(previous: BackgroundRuntime): BackgroundRuntime {
		return new BackgroundRuntime(previous.emit, previous.stateChanged, previous.tasks, previous.running);
	}

	list(): TaskSnapshot[] {
		return [...this.tasks.values()].sort((a, b) => b.info.startedAt - a.info.startedAt).map(snapshot);
	}

	hasRunningTasks(): boolean {
		return this.running.size > 0;
	}

	runningNotifiedTaskIds(): string[] {
		return [...this.running];
	}

	get(id: string): TaskSnapshot | undefined {
		const task = this.tasks.get(id);
		return task ? snapshot(task) : undefined;
	}

	output(id: string): string | undefined {
		return this.tasks.get(id)?.output;
	}

	read(id: string): string | undefined {
		const task = this.tasks.get(id);
		if (!task) return undefined;
		if (task.info.type === "codemode") return tail(task.output);
		return task.result ? contentText(task.result.content) : task.output + runningLogNote(task.info);
	}

	start(
		command: string,
		cwd: string,
		options: {
			notify?: boolean;
			heartbeat?: number;
			timeout?: number;
			ctx?: ExtensionContext;
			shellOptions?: ShellOptions;
			onUpdate?: AgentToolUpdateCallback<BashToolDetails | undefined>;
		} = {},
	): TaskSnapshot {
		const timeoutMs = resolveTimeoutMs(options.timeout);
		const heartbeatMs = resolveHeartbeatMs(options.heartbeat);
		const reason = commandBlockReason(command);
		if (reason !== null) throw new Error(reason);
		const { shellOptions = {} } = options;
		const task = this.createTask(command, cwd, "bash", { notify: options.notify, heartbeatMs, timeoutMs });
		const tool = createBashToolDefinition(cwd, {
			...shellOptions,
			operations: {
				exec: (shellCommand, shellCwd, { onData, env }) => {
					const { shell, args, commandTransport: transport = "argv" } = getShellConfig(shellOptions.shellPath);
					const fromStdin = transport === "stdin";
					const child = spawn(shell, transport === "argv" ? [...args, shellCommand] : args, {
						cwd: shellCwd,
						env: transport === "env" ? { ...env, [SHELL_COMMAND_ENV_VAR]: shellCommand } : env,
						detached: process.platform !== "win32",
						stdio: [fromStdin ? "pipe" : "ignore", "pipe", "pipe"],
					});
					task.info.pid = child.pid ?? null;
					if (fromStdin) {
						child.stdin?.on("error", () => {});
						child.stdin?.end(shellCommand);
					}
					child.stdout?.on("data", onData);
					child.stderr?.on("data", onData);
					return new Promise((resolve, reject) => {
						child.once("error", reject);
						child.once("close", (code, signal) => {
							const exitCode = code ?? (signal ? 128 + (osConstants.signals[signal] ?? 0) : 1);
							clearTaskTimeout(task);
							task.info.exitCode = exitCode;
							resolve({ exitCode });
						});
					});
				},
			},
		});
		void tool
			.execute(
				task.info.id,
				{ command },
				undefined,
				(result) => {
					this.recordShellLog(task, result.details);
					if (task.info.status !== "running" || this.tasks.get(task.info.id) !== task) return;
					setOutput(task, contentText(result.content));
					options.onUpdate?.(result);
				},
				options.ctx as ExtensionToolContext,
			)
			.then(
				(result) => {
					this.recordShellLog(task, result.details);
					if (task.info.timedOut) {
						const text = `${contentText(result.content)}\n\nCommand timed out after ${options.timeout} seconds`;
						result = { ...result, content: [{ type: "text", text }], isError: true };
					}
					this.finishShell(task, result);
				},
				(error: unknown) => {
					const text = errorMessage(error);
					this.finishShell(task, { content: [{ type: "text", text }], details: undefined, isError: true });
				},
			);
		return snapshot(task);
	}

	startOperation(command: string, cwd: string, execute: (signal: AbortSignal) => Promise<TaskResult>): TaskSnapshot {
		const controller = new AbortController();
		const task = this.createTask(command, cwd, "codemode", { notify: false, controller });
		void Promise.resolve()
			.then(() => execute(controller.signal))
			.catch(
				(error: unknown): TaskResult => ({
					content: [{ type: "text", text: errorMessage(error) }],
					details: undefined,
					isError: true,
				}),
			)
			.then((result) => {
				if (task.info.status !== "running") return;
				task.result = result;
				setOutput(task, contentText(result.content));
				this.finish(task, result.isError ? 1 : 0);
			});
		return snapshot(task);
	}

	private createTask(
		command: string,
		cwd: string,
		type: TaskSnapshot["type"],
		options: { notify?: boolean; heartbeatMs?: number; timeoutMs?: number; controller?: AbortController },
	): ManagedTask {
		const { notify = true, heartbeatMs = HEARTBEAT_MS, timeoutMs, controller } = options;
		const id = this.newId(type);
		const now = Date.now();
		const task: ManagedTask = {
			info: {
				id,
				type,
				command,
				notify,
				cwd,
				pid: null,
				logFile: null,
				logError: null,
				startedAt: now,
				updatedAt: now,
				lastOutputAt: null,
				status: "running",
				exitCode: null,
				timedOut: false,
				stopReason: null,
			},
			controller,
			output: "",
			timers: {},
			waiters: new Set(),
		};
		this.tasks.set(id, task);
		this.scheduleHeartbeat(task, heartbeatMs);
		if (timeoutMs !== undefined) {
			task.timers.timeout = setTimeout(() => {
				task.timers.timeout = undefined;
				if (task.info.status !== "running") return;
				task.info.timedOut = true;
				this.terminate(task);
			}, timeoutMs);
			task.timers.timeout.unref?.();
		}
		if (notify) {
			this.running.add(id);
			this.reportState();
		}
		return task;
	}

	stop(id: string, reason: "user" | "agent"): boolean {
		const task = this.tasks.get(id);
		if (task?.info.status !== "running") return false;
		task.info.stopReason = reason;
		task.info.updatedAt = Date.now();
		clearTaskTimeout(task);
		this.terminate(task);
		return true;
	}

	clear(): number {
		let count = 0;
		for (const [id, task] of this.tasks) {
			if (task.info.status === "running") continue;
			this.tasks.delete(id);
			this.removeLog(task);
			count++;
		}
		return count;
	}

	shutdown(reason: ShutdownReason): void {
		const tasks = [...this.tasks.values()];
		this.tasks.clear();
		this.running.clear();
		for (const task of tasks) {
			if (task.info.status === "running") {
				task.info.stopReason = reason;
				if (task.controller) {
					task.controller.abort();
				} else {
					this.signalShell(task, "SIGKILL");
				}
				this.finish(task, null);
				if (task.info.notify) this.emit(taskEvent("exit", task));
			}
			this.removeLog(task);
		}
	}

	private reportState(stoppedByUser = false): void {
		this.stateChanged(this.runningNotifiedTaskIds(), stoppedByUser);
	}

	private removeLog(task: ManagedTask): void {
		if (task.info.logFile === null) return;
		try {
			unlinkSync(task.info.logFile);
		} catch {}
	}

	private signalShell(task: ManagedTask, signal: NodeJS.Signals | 0): boolean {
		const { pid, exitCode } = task.info;
		const windows = process.platform === "win32";
		if (pid === null || (windows && exitCode !== null)) return false;
		try {
			return process.kill(windows ? pid : -pid, signal);
		} catch {
			return false;
		}
	}

	private terminate(task: ManagedTask): void {
		clearTimeout(task.timers.heartbeat);
		if (task.controller) {
			task.controller.abort();
			if (!task.timers.force) {
				task.timers.force = setTimeout(() => {
					task.timers.force = undefined;
					if (task.info.status === "running") this.finish(task, 1);
				}, TERMINATION_GRACE_MS);
			}
			return;
		}
		if (task.timers.force || task.info.exitCode !== null || !this.signalShell(task, "SIGTERM")) return;
		task.timers.force = setTimeout(() => {
			task.timers.force = undefined;
			this.signalShell(task, "SIGKILL");
			if (task.result) this.finishShell(task, task.result);
		}, TERMINATION_GRACE_MS);
	}

	private scheduleHeartbeat(task: ManagedTask, intervalMs: number): void {
		task.timers.heartbeat = setTimeout(() => {
			const nextMs = task.info.notify ? Math.min(intervalMs * 2, MAX_TIMER_MS) : intervalMs;
			this.scheduleHeartbeat(task, nextMs);
			if (task.info.notify) this.emit(taskEvent("running", task));
		}, intervalMs);
		task.timers.heartbeat.unref();
	}

	private recordShellLog(task: ManagedTask, details: BashToolDetails | undefined): void {
		if (details?.fullOutputError !== undefined) {
			task.info.logFile = null;
			task.info.logError = details.fullOutputError;
		} else if (details?.fullOutputPath !== undefined) {
			task.info.logFile = details.fullOutputPath;
			task.info.logError = null;
		}
	}

	private finishShell(task: ManagedTask, result: TaskResult): void {
		task.result = result;
		if (result.isError && !task.output) task.output = contentText(result.content);
		if (task.timers.force && this.signalShell(task, 0)) return;
		this.finish(task, task.info.exitCode ?? 1);
		if (this.tasks.get(task.info.id) !== task) this.removeLog(task);
	}

	private finish(task: ManagedTask, code: number | null): void {
		if (task.info.status !== "running") return;
		task.info.exitCode = code;
		task.info.status = task.info.stopReason ? "stopped" : code === 0 && !task.result?.isError ? "completed" : "failed";
		task.info.updatedAt = Date.now();
		clearAllTimers(task);
		const result: WaitResult = { task: snapshot(task), output: task.output, result: task.result };
		for (const waiter of task.waiters) waiter(result);
		task.waiters.clear();
		if (task.info.notify && this.tasks.get(task.info.id) === task) {
			this.running.delete(task.info.id);
			this.notifyExit(task);
		}
	}

	private notifyExit(task: ManagedTask): void {
		if (task.info.type === "bash" && task.result?.structuredContent !== undefined) {
			task.result = { ...task.result, structuredContent: undefined };
		}
		this.emit(taskEvent("exit", task));
		this.reportState(task.info.stopReason === "user");
	}

	promote(id: string): boolean {
		const task = this.tasks.get(id);
		if (!task || task.info.notify) return false;
		task.info.notify = true;
		if (task.info.status === "running") {
			this.running.add(id);
			this.reportState();
		} else this.notifyExit(task);
		return true;
	}

	discard(id: string, { keepLog = false } = {}): boolean {
		const task = this.tasks.get(id);
		if (!task || task.info.notify) return false;
		if (task.info.status === "running") this.stop(task.info.id, "agent");
		else if (!keepLog) this.removeLog(task);
		this.tasks.delete(task.info.id);
		return true;
	}

	waitForExit(
		id: string,
		ms: number | undefined,
		signal?: AbortSignal,
		handoffSignal?: AbortSignal,
	): Promise<WaitResult | null> {
		const task = this.tasks.get(id);
		if (!task) return Promise.resolve(null);
		if (task.info.status !== "running")
			return Promise.resolve({ task: snapshot(task), output: task.output, result: task.result });
		if (signal?.aborted || handoffSignal?.aborted) return Promise.resolve(null);
		return new Promise((resolve) => {
			let settled = false;
			const settle = (value: WaitResult | null): void => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				signal?.removeEventListener("abort", onAbort);
				handoffSignal?.removeEventListener("abort", onAbort);
				task.waiters.delete(waiter);
				resolve(value);
			};
			const waiter = (result: WaitResult): void => settle(result);
			const onAbort = (): void => settle(null);
			const timer = ms === undefined ? undefined : setTimeout(() => settle(null), ms);
			signal?.addEventListener("abort", onAbort, { once: true });
			handoffSignal?.addEventListener("abort", onAbort, { once: true });
			task.waiters.add(waiter);
		});
	}
}
