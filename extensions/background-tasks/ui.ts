import { contentText } from "@earendil-works/pi-ai";
import type {
	CustomMessageEntryDraft,
	ExtensionAPI,
	ExtensionContext,
	MessageRenderer,
	Theme,
} from "@earendil-works/pi-coding-agent";
import { Image, matchesKey, visibleWidth } from "@earendil-works/pi-tui";
import { openDashboard } from "../shared/dashboard.ts";
import { formatDuration } from "../shared/format.ts";
import { type Column, fitLine, messageLines, type StatusMarker } from "../shared/ui.ts";
import { BACKGROUND_TASK_MESSAGE } from "./events.ts";
import { elapsed, eventText, lastOutputLine, oneLine, taskIcon, taskKind, taskStatus, visibleTasks } from "./render.ts";
import type { BackgroundRuntime, TaskEvent, TaskSnapshot } from "./runtime.ts";

const TASK_ROWS = 10;
const OUTPUT_ROWS = 10;

interface TaskMessageDetails {
	event: Pick<TaskEvent, "type" | "task"> & { output?: string };
}

export function taskMessage(event: TaskEvent) {
	return {
		customType: BACKGROUND_TASK_MESSAGE,
		content: event.result
			? [{ type: "text" as const, text: eventText(event) }, ...event.result.content]
			: eventText(event),
		display: true,
		details: {
			event: { type: event.type, task: event.task, output: event.result ? undefined : event.output },
		} satisfies TaskMessageDetails,
	};
}

export const renderTaskEvent: MessageRenderer<TaskMessageDetails> = (message, options, theme) => {
	const event = message.details?.event;
	if (!event) return undefined;
	const { task } = event;
	const marker = taskKind(task);
	const blocks = options.expanded && Array.isArray(message.content) ? message.content.slice(1) : undefined;
	const output = blocks ? contentText(blocks) : event.output;
	const entry = {
		marker,
		name: "bg",
		status: marker === "done" ? "finished" : marker,
		detail: oneLine(task.command),
		id: task.id,
		duration: formatDuration(elapsed(task, message.timestamp)),
		body: options.expanded ? output?.trim() || "(no output)" : undefined,
	};
	const component = messageLines(entry, theme, "toolOutput");
	if (options.expanded) {
		for (const block of blocks ?? []) {
			if (block.type === "image")
				component.addChild(new Image(block.data, block.mimeType, { fallbackColor: (text) => theme.fg("muted", text) }));
		}
	}
	return component;
};

function countsText(tasks: readonly TaskSnapshot[], theme: Theme): string {
	const counts: Record<StatusMarker, number> = { running: 0, done: 0, failed: 0, stopped: 0 };
	for (const task of tasks) counts[taskKind(task)] += 1;
	const parts: string[] = [];
	if (counts.running > 0) parts.push(theme.fg("success", `● ${counts.running} running`));
	if (counts.done > 0) parts.push(theme.fg("success", `✓ ${counts.done} done`));
	if (counts.failed > 0) parts.push(theme.fg("error", `✗ ${counts.failed} failed`));
	if (counts.stopped > 0) parts.push(theme.fg("dim", `• ${counts.stopped} stopped`));
	return parts.join("  ");
}

function layout(tasks: readonly TaskSnapshot[], width: number, now: number): Column[] {
	const task = tasks.reduce((size, item) => Math.max(size, visibleWidth(item.id) + 2), 6);
	const time = tasks.reduce((size, item) => Math.max(size, formatDuration(elapsed(item, now)).length), 4);
	const status = Math.min(
		20,
		tasks.reduce((size, item) => Math.max(size, taskStatus(item).length), 6),
	);
	const rest = Math.max(0, width - task - time - status - 8);
	const command = Math.max(0, Math.ceil(rest / 2));
	return [
		{ width: task },
		{ width: command },
		{ width: status },
		{ width: Math.max(0, rest - command) },
		{ width: time, alignEnd: true },
	];
}

export class BackgroundUI {
	private readonly pi: ExtensionAPI;
	private readonly runtime: BackgroundRuntime;
	private readonly ctx: ExtensionContext;
	private closing = false;
	private readonly pending: TaskEvent[];

	constructor(pi: ExtensionAPI, runtime: BackgroundRuntime, ctx: ExtensionContext, pending: TaskEvent[] = []) {
		this.ctx = ctx;
		this.pending = pending;
		this.pi = pi;
		this.runtime = runtime;
	}

	resume(wake = true): void {
		if (!this.closing && this.ctx.isIdle()) this.flush(wake);
	}

	handleEvent(event: TaskEvent): void {
		if (this.closing || (event.type === "exit" && event.task.stopReason === "user")) this.send([event], false);
		else if (this.ctx.isIdle()) this.send([event], true);
		else this.pending.push(event);
	}

	takeEntries(): CustomMessageEntryDraft[] {
		return this.pending.splice(0).map((event) => ({ type: "custom_message", ...taskMessage(event) }));
	}

	flush(wake: boolean): void {
		this.send(this.pending.splice(0), wake);
	}

	close(): void {
		this.closing = true;
		this.flush(false);
	}

	private send(events: readonly TaskEvent[], wake: boolean): void {
		events.forEach((event, index) => {
			this.pi.sendMessage<TaskMessageDetails>(taskMessage(event), {
				triggerTurn: wake && index === events.length - 1 && event.task.stopReason !== "user",
			});
		});
	}

	open(ctx: ExtensionContext): Promise<void> {
		let follow = true;
		let scroll = 0;
		let outputCache: { id: string; updatedAt: number; lines: string[] } | undefined;
		const outputLines = (task: TaskSnapshot) => {
			if (outputCache?.id === task.id && outputCache.updatedAt === task.updatedAt) return outputCache.lines;
			const lines = (this.runtime.output(task.id)?.trim() || "(no output yet)").split(/\r?\n/);
			outputCache = { id: task.id, updatedAt: task.updatedAt, lines };
			return lines;
		};
		return openDashboard(ctx, {
			title: "Background tasks",
			inactive: "Finished",
			headings: ["Task", "Command", "Status", "Last output", "Time"],
			keys: "shift+↑/↓ scroll   f follow   c clear",
			maxRows: TASK_ROWS,
			list: () => visibleTasks(this.runtime),
			hasRunning: () => this.runtime.hasRunningTasks(),
			running: (task) => task.status === "running",
			stop: (task) => this.runtime.stop(task.id, "user"),
			move: () => {
				follow = true;
			},
			input: (key, task) => {
				if (key === "f") follow = !follow;
				if (key === "c") this.runtime.clear();
				const up = matchesKey(key, "shift+up");
				if (!up && !matchesKey(key, "shift+down")) return;
				const max = Math.max(0, outputLines(task).length - OUTPUT_ROWS);
				scroll = Math.max(0, Math.min(max, scroll + (up ? -OUTPUT_ROWS : OUTPUT_ROWS)));
				follow = scroll === max;
			},
			summary: countsText,
			layout,
			row: (task, theme, now) => [
				`${taskIcon(task, theme)} ${task.id}`,
				oneLine(task.command),
				theme.fg("dim", taskStatus(task)),
				theme.fg("dim", lastOutputLine(this.runtime.output(task.id))),
				theme.fg("dim", formatDuration(elapsed(task, now))),
			],
			details: (task, theme, width) => {
				const output = outputLines(task);
				const max = Math.max(0, output.length - OUTPUT_ROWS);
				scroll = follow ? max : Math.min(scroll, max);
				const pid = task.pid === null ? "" : ` · pid ${task.pid}`;
				const header = `${task.id}${pid} · ${task.cwd}`;
				const lines = [theme.fg("muted", header) + (follow ? theme.fg("dim", " · follow") : "")];
				for (const line of output.slice(scroll, scroll + OUTPUT_ROWS)) lines.push(theme.fg("toolOutput", line));
				const log = task.logError === null ? task.logFile : `Log not saved: ${task.logError}`;
				if (log) lines.push(fitLine(theme.fg("dim", log), width));
				return lines;
			},
		});
	}
}
