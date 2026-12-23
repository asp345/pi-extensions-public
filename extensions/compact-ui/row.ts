import { isAbsolute, relative } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { highlightCode, type Theme, type ThemeColor } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { handoffTaskId } from "../background-tasks/events.ts";
import { editResultPath, fileChangesOf } from "../bash-diff/details.ts";
import { formatDuration } from "../shared/format.ts";
import { isRecord, record, text } from "../shared/json.ts";
import { fitLine, statusMarker, TOOL_ARGUMENT_COLOR, toolHeading, wrapLines } from "../shared/ui.ts";
import { countChangedLines, renderDiffRows } from "./diff.ts";
import { languageFromPath } from "./language.ts";

export const RUNNING_REFRESH_MS = 1000;

const OUTPUT_PREFIX = " › ";
const INDENT = "   ";
const MAX_INLINE_CHANGES = 100;
const MIN_VISIBLE_DURATION_MS = 4000;

export interface ToolRowState {
	name: string;
	args: unknown;
	cwd: string;
	expanded: boolean;
	executionStarted: boolean;
	isPartial: boolean;
	result?: {
		content: Array<{ type: string; text?: string }>;
		isError: boolean;
		details?: unknown;
		durationMs?: number;
	};
	startedAt?: number;
}

type ToolRowStatus = "queued" | "running" | "background" | "done" | "error";

interface DiffBlock {
	path: string;
	diff: string;
	added: number;
	removed?: number;
}

export function rowStatus(row: ToolRowState): ToolRowStatus {
	if (row.result?.isError) return "error";
	if (row.result && !row.isPartial) return handoffTaskId(row.result.details) ? "background" : "done";
	if (row.executionStarted) return "running";
	return "queued";
}

export function rowDuration(row: ToolRowState, now: number): number | undefined {
	if (row.result && !row.isPartial) return row.result.durationMs;
	return row.startedAt === undefined ? undefined : now - row.startedAt;
}

function firstString(value: unknown): string | undefined {
	if (typeof value === "string") return value.trim() ? value : undefined;
	const items = Array.isArray(value) ? value : isRecord(value) ? Object.values(value) : [];
	for (const item of items) {
		const found = firstString(item);
		if (found !== undefined) return found;
	}
	return undefined;
}

function argumentPreview(row: ToolRowState): string[] {
	const args = record(row.args) ?? {};
	switch (row.name) {
		case "edit":
		case "write":
			return [text(args.path)];
		case "grep":
		case "find":
			return [text(args.pattern), text(args.path)];
		case "bash":
			return [text(args.command)];
		case "bg":
			return [text(args.action), text(args.id)];
		case "subagent": {
			const action = text(args.action);
			if (action === "launch") return [action, text(args.name)];
			if (action === "send_message" || action === "configure" || action === "stop") return [action, text(args.to)];
			return [action];
		}
		case "goal":
			return [text(args.action), text(args.action === "complete" ? args.summary : args.reason)];
		default:
			return [firstString(row.args) ?? ""];
	}
}

function compactLine(value: string): string {
	return plain(value).replace(/\s+/gu, " ").trim();
}

function plain(value: string): string {
	return stripVTControlCharacters(value).replace(/\r/gu, "").replace(/\t/gu, INDENT);
}

function outputText(row: ToolRowState): string {
	let text = "";
	for (const block of row.result?.content ?? []) {
		if (block.type !== "text" || typeof block.text !== "string") continue;
		const value = plain(block.text);
		if (!value) continue;
		if (text && !text.endsWith("\n") && !value.startsWith("\n")) text += "\n";
		text += value;
	}
	return text.trimEnd();
}

function primaryDiff(row: ToolRowState, status: ToolRowStatus): DiffBlock | undefined {
	const path = text(record(row.args)?.path);
	const diff = row.result && !row.result.isError ? record(row.result.details)?.diff : undefined;
	if (typeof diff === "string" && diff) {
		return { path: editResultPath(row.result?.details) ?? path, diff, ...countChangedLines(diff) };
	}
	if (row.name !== "write" || status !== "done") return undefined;
	const content = record(row.args)?.content;
	if (typeof content !== "string" || !content) return undefined;
	const lines = content.replace(/\n$/u, "").split("\n");
	return {
		path,
		added: lines.length,
		get diff() {
			const numberWidth = String(lines.length).length;
			return lines.map((line, index) => `+${String(index + 1).padStart(numberWidth)} ${line}`).join("\n");
		},
	};
}

function fileChangeBlocks(row: ToolRowState): DiffBlock[] {
	return fileChangesOf(row.result?.details).map((change) => ({ ...change, ...countChangedLines(change.diff) }));
}

function displayPath(path: string, cwd: string): string {
	if (!isAbsolute(path)) return path;
	const rel = relative(cwd, path);
	return rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel : path;
}

function marker(status: ToolRowStatus, theme: Theme): string {
	switch (status) {
		case "error":
			return statusMarker("failed", theme);
		case "done":
			return statusMarker("done", theme);
		case "background":
			return theme.fg("warning", "⇣");
		case "queued":
			return theme.fg("dim", "▹");
		case "running":
			return statusMarker("running", theme);
	}
}

function displayName(name: string): string {
	const index = name.lastIndexOf("__");
	return index === -1 ? name : name.slice(index + 2);
}

function headerLine(
	row: ToolRowState,
	status: ToolRowStatus,
	output: string,
	hasPrimaryDiff: boolean,
	theme: Theme,
	width: number,
	now: number,
): string {
	const separator = theme.fg("dim", " · ");
	const name = displayName(row.name);
	const head = toolHeading(marker(status, theme), name, theme);
	const tail: string[] = [];
	if ((status === "done" || status === "error") && output && !hasPrimaryDiff) {
		let count = 1;
		for (let i = output.indexOf("\n"); i !== -1; i = output.indexOf("\n", i + 1)) count++;
		tail.push(theme.fg("dim", `${count} lines`));
	}
	const backgroundTaskId = status === "background" ? handoffTaskId(row.result?.details) : undefined;
	if (backgroundTaskId) tail.push(theme.fg("accent", backgroundTaskId));
	const duration = rowDuration(row, now);
	if (duration !== undefined && duration >= MIN_VISIBLE_DURATION_MS) {
		tail.push(theme.fg("dim", formatDuration(duration)));
	}
	if (status === "error") tail.push(theme.fg("error", "error"));
	const details = tail.join(separator);
	const suffix = details ? `${separator}${details}` : "";
	const [primary, secondary] = argumentPreview(row).map(compactLine).filter(Boolean);
	const available = width - 1 - visibleWidth(head) - visibleWidth(suffix);
	if (!primary || available < 2) return truncateToWidth(details ? `${head} ${details}` : head, width, "");
	const preview = theme.fg(TOOL_ARGUMENT_COLOR, primary) + (secondary ? separator + theme.fg("dim", secondary) : "");
	return `${head} ${truncateToWidth(preview, available, "…")}${suffix}`;
}

function diffCounts({ added, removed }: DiffBlock, theme: Theme): string {
	const removedCount = removed === undefined ? "" : ` ${theme.fg("toolDiffRemoved", `-${removed}`)}`;
	return ` ${theme.fg("toolDiffAdded", `+${added}`)}${removedCount}`;
}

function diffSummaryLine(row: ToolRowState, block: DiffBlock, theme: Theme, width: number): string {
	const prefix = ` ${INDENT}`;
	const counts = diffCounts(block, theme);
	const available = Math.max(1, width - visibleWidth(prefix) - visibleWidth(counts));
	const path = fitLine(
		row.name === "edit" || row.name === "write" ? block.path : displayPath(block.path, row.cwd),
		available,
	);
	return truncateToWidth(`${prefix}${theme.fg("muted", path)}${counts}`, width, "");
}

function wrapBlock(
	lines: string[],
	text: string,
	prefix: string,
	color: ThemeColor | undefined,
	theme: Theme,
	width: number,
): void {
	const available = Math.max(1, width - 1 - visibleWidth(prefix));
	wrapLines(text, available).forEach((line, index) => {
		const indent = index === 0 ? theme.fg("dim", prefix) : INDENT;
		const body = color ? theme.fg(color, line || " ") : line || " ";
		lines.push(truncateToWidth(` ${indent}${body}`, width, ""));
	});
}

function argEntries(args: unknown): Array<[string, string]> {
	const entries = record(args);
	if (!entries) {
		return args === undefined ? [] : [["", JSON.stringify(args) ?? ""]];
	}
	return Object.entries(entries).map(([key, value]) => [
		key,
		typeof value === "string" ? value : JSON.stringify(value),
	]);
}

function renderArgs(lines: string[], row: ToolRowState, theme: Theme, width: number): boolean {
	if (row.name === "edit" || row.name === "write") return false;
	const entries = argEntries(row.args);
	if (entries.length === 0) return false;
	for (const [key, value] of entries) {
		const text = `${key ? `${key}: ` : ""}${plain(value ?? "").trimEnd()}`;
		wrapBlock(lines, text, INDENT, "muted", theme, width);
	}
	return true;
}

function renderBlocks(lines: string[], row: ToolRowState, blocks: DiffBlock[], theme: Theme, width: number): void {
	const parallelCalls = record(row.result?.details)?.parallelCalls;
	if (blocks.length && typeof parallelCalls === "number" && parallelCalls > 1) {
		lines.push(fitLine(theme.fg("muted", `    Combined diff for ${parallelCalls} parallel calls`), width));
	}
	for (const block of blocks) {
		lines.push(diffSummaryLine(row, block, theme, width));
		if (!row.expanded && block.added + (block.removed ?? 0) > MAX_INLINE_CHANGES) continue;
		const rows = renderDiffRows(block.diff, block.path, Math.max(1, width - 1), theme);
		for (const line of rows) lines.push(truncateToWidth(` ${line}`, width, ""));
	}
}

export function renderToolRow(row: ToolRowState, theme: Theme, width: number, now: number): string[] {
	const status = rowStatus(row);
	const primary = primaryDiff(row, status);
	const output = !primary && (row.expanded || status === "done" || status === "error") ? outputText(row) : "";
	const lines = [headerLine(row, status, output, Boolean(primary), theme, width, now)];
	if (row.expanded && renderArgs(lines, row, theme, width)) lines.push("");
	if (primary || !row.expanded) {
		renderBlocks(lines, row, primary ? [primary] : fileChangeBlocks(row), theme, width);
		return lines;
	}
	const waiting = status === "running" || status === "queued";
	const body = output || (waiting ? "waiting for output..." : "no output");
	const color = output && status !== "error" ? "toolOutput" : "muted";
	const args = record(row.args);
	const path = row.name === "read" && color === "toolOutput" ? text(args?.path ?? args?.file_path) : "";
	const lang = path ? languageFromPath(path, output) : undefined;
	const content = lang ? highlightCode(output, lang).join("\n") : body;
	wrapBlock(lines, content, OUTPUT_PREFIX, lang ? undefined : color, theme, width);
	const changes = fileChangeBlocks(row);
	if (changes.length > 0) {
		lines.push("");
		renderBlocks(lines, row, changes, theme, width);
	}
	return lines;
}
