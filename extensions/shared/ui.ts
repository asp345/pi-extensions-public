import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { Container, sliceByColumn, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

export type StatusMarker = "running" | "done" | "failed" | "stopped";

export function statusMarker(status: StatusMarker, theme: Theme): string {
	switch (status) {
		case "running":
			return theme.fg("warning", "▹");
		case "done":
			return theme.fg("success", "▸");
		case "failed":
			return theme.fg("error", "×");
		case "stopped":
			return theme.fg("dim", "•");
	}
}

export function fitLine(line: string, width: number): string {
	if (visibleWidth(line) <= width) return line;
	return `${sliceByColumn(line, 0, Math.max(0, width - 1), true)}…`;
}

export function wrapLines(text: string, width: number): string[] {
	return text.split("\n").flatMap((line) => {
		const parts = wrapTextWithAnsi(line, width);
		return parts.length > 0 ? parts : [""];
	});
}

function cellEnd(text: string, width: number): string {
	const value = visibleWidth(text) <= width ? text : truncateToWidth(text, width, "", false);
	return " ".repeat(Math.max(0, width - visibleWidth(value))) + value;
}

export function highlight(line: string, width: number, theme: Theme): string {
	return truncateToWidth(line, width, "", true)
		.split("\x1b[0m")
		.map((segment) => theme.bg("selectedBg", segment))
		.join("\x1b[0m");
}

export function frame(lines: string[], width: number, theme: Theme, title: string): string[] {
	const inner = Math.max(1, width - 2);
	const label = theme.fg("accent", theme.bold(` ${title} `));
	const fill = "─".repeat(Math.max(0, inner - 1 - visibleWidth(label)));
	return [
		truncateToWidth(`${theme.fg("border", "╭─")}${label}${theme.fg("border", `${fill}╮`)}`, width, ""),
		...lines.map(
			(line) => `${theme.fg("border", "│")}${truncateToWidth(` ${line}`, inner, "", true)}${theme.fg("border", "│")}`,
		),
		theme.fg("border", `╰${"─".repeat(inner)}╯`),
	];
}

export interface Column {
	width: number;
	alignEnd?: boolean;
}

export function tableRow(values: string[], columns: Column[]): string {
	return columns
		.map((column, index) => ({ column, value: values[index] ?? "" }))
		.filter(({ column }) => column.width > 0)
		.map(({ column, value }) =>
			column.alignEnd ? cellEnd(value, column.width) : truncateToWidth(value, column.width, "", true),
		)
		.join("  ");
}

export const TOOL_ARGUMENT_COLOR = "toolDiffContext";

export function toolHeading(marker: string, name: string, theme: Theme): string {
	return ` ${marker} ${theme.fg("toolTitle", name)}`;
}

interface MessageEntry {
	marker: StatusMarker | "message";
	name: string;
	status: string;
	detail: string;
	id?: string;
	duration?: string;
	body?: string;
}

function messageHeader(entry: MessageEntry, theme: Theme, width: number): string {
	const marker = entry.marker === "message" ? theme.fg("accent", "◆") : statusMarker(entry.marker, theme);
	const title = toolHeading(marker, entry.name, theme);
	const status = theme.fg(TOOL_ARGUMENT_COLOR, entry.status);
	const head = `${title} ${status}`;
	const separator = theme.fg("dim", " · ");
	const id = entry.id ? separator + theme.fg("accent", entry.id) : "";
	const duration = entry.duration ? separator + theme.fg("dim", entry.duration) : "";
	const remaining = width - visibleWidth(head);
	const suffix = visibleWidth(id + duration) <= remaining ? id + duration : id;
	const available = remaining - visibleWidth(suffix) - visibleWidth(separator);
	if (!entry.detail || available < 2) return truncateToWidth(head + suffix, width, "…");
	return head + separator + theme.fg("dim", fitLine(entry.detail, available)) + suffix;
}

export const COMPACT_MESSAGE = Symbol.for("pi-config:compact-message");

export function messageLines(
	entry: MessageEntry,
	theme: Theme,
	bodyColor: ThemeColor = "customMessageText",
): Container {
	const component = new Container();
	Reflect.set(component, COMPACT_MESSAGE, true);
	let cache: { width: number; lines: string[] } | undefined;
	component.addChild({
		render(width) {
			if (cache?.width === width) return cache.lines;
			const lines = [messageHeader(entry, theme, width)];
			cache = { width, lines };
			if (!entry.body) return lines;
			wrapLines(entry.body, Math.max(1, width - 4)).forEach((line, index) => {
				const prefix = index === 0 ? theme.fg("dim", "╰─ ") : "   ";
				lines.push(truncateToWidth(` ${prefix}${theme.fg(bodyColor, line)}`, width, ""));
			});
			return lines;
		},
		invalidate() {
			cache = undefined;
		},
	});
	return component;
}
