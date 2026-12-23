import type { Theme } from "@earendil-works/pi-coding-agent";
import { formatDuration } from "../shared/format.ts";
import type { StatusMarker } from "../shared/ui.ts";
import type { BackgroundRuntime, TaskEvent, TaskSnapshot } from "./runtime.ts";

function relative(timestamp: number, now = Date.now()): string {
	const diff = now - timestamp;
	return diff < 1000 ? "just now" : `${formatDuration(diff)} ago`;
}

export function taskStatus(task: TaskSnapshot): string {
	if (task.timedOut) return "timed out";
	if (task.status === "running") return "running";
	if (task.status === "stopped") {
		if (task.stopReason === "user") return "stopped by user";
		if (task.stopReason === "agent") return "stopped by agent";
		if (task.stopReason === null) return "stopped";
		return `stopped on session ${task.stopReason}`;
	}
	return task.exitCode === null || task.type === "codemode" ? task.status : `${task.status} (exit ${task.exitCode})`;
}

export function taskKind(task: TaskSnapshot): StatusMarker {
	if (task.status === "running") return "running";
	if (task.timedOut || task.status === "failed") return "failed";
	if (task.status === "stopped") return "stopped";
	return "done";
}

export function taskIcon(task: TaskSnapshot, theme: Theme): string {
	switch (taskKind(task)) {
		case "running":
			return theme.bold("◈");
		case "done":
			return theme.fg("success", "✓");
		case "failed":
			return theme.fg("error", "✗");
		case "stopped":
			return theme.fg("dim", "•");
	}
}

export function elapsed(task: TaskSnapshot, now = Date.now()): number {
	return (task.status === "running" ? now : task.updatedAt) - task.startedAt;
}

export function eventText({ type, task, output, result }: TaskEvent): string {
	const duration = formatDuration(elapsed(task));
	if (type === "running") return `Background task ${task.id} is still running (${duration} elapsed).`;
	const summary = `Background task ${task.id} ${taskStatus(task)} after ${duration}.`;
	const tail = output.trimEnd();
	return result || !tail ? summary : `${summary}\n\n${tail}`;
}

export function taskLine(task: TaskSnapshot): string {
	const pid = task.pid === null ? "" : ` · pid ${task.pid}`;
	return `${task.id} · ${taskStatus(task)}${pid} · ${oneLine(task.command)} · ${relative(task.lastOutputAt ?? task.updatedAt)}`;
}

export function oneLine(text: string): string {
	return text.replace(/\s*[\r\n]+\s*/g, " ⏎ ").trim();
}

export function lastOutputLine(output: string | undefined): string {
	return output?.split(/[\r\n]+/).findLast((line) => line.trim()) ?? "";
}

export function visibleTasks(runtime: BackgroundRuntime): TaskSnapshot[] {
	return runtime.list().filter((task) => task.notify);
}
