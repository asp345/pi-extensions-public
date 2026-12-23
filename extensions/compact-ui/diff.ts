import { highlightCode, type Theme, type ThemeColor } from "@earendil-works/pi-coding-agent";
import {
	type Color,
	colorToOkhsl,
	okhslColor,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { languageFromPath } from "./language.ts";

const MIN_NUMBER_WIDTH = 3;
const DIFF_BG_LIGHTNESS = 0.22;
const CONTEXT_LINES = 3;
const OMITTED_LINES = "…";

type CodeLineKind = "added" | "removed" | "context";

interface CodeLine {
	kind: CodeLineKind;
	number: string;
	code: string;
	codeColor?: ThemeColor;
}

const GUTTER_COLOR: Record<CodeLineKind, ThemeColor> = {
	added: "toolDiffAdded",
	removed: "toolDiffRemoved",
	context: "thinkingText",
};

export function countChangedLines(diff: string): { added: number; removed: number } {
	let added = 0;
	let removed = 0;
	for (const line of diff.split("\n")) {
		if (line.startsWith("+")) added++;
		else if (line.startsWith("-")) removed++;
	}
	return { added, removed };
}

function diffGutterWidth(lines: readonly string[]): number {
	for (const line of lines) {
		const match = /^[-+ ] *\d+ /.exec(line);
		if (match) return match[0].length;
	}
	return 0;
}

function trimDiffContext(diff: string): string {
	return diff.replace(/^ [^\n]*(?:\n [^\n]*)*/gmu, (block, offset: number) => {
		const lines = block.split("\n");
		const before = offset === 0 ? 0 : CONTEXT_LINES;
		const after = offset + block.length === diff.length ? 0 : CONTEXT_LINES;
		const omitted = lines.findIndex((line) => line.trim() === "...");
		if (omitted === -1 && lines.length <= before + after) return block;
		const marker = before > 0 && after > 0 ? [` ${OMITTED_LINES}`] : [];
		return [
			...lines.slice(0, omitted === -1 ? before : Math.min(before, omitted)),
			...marker,
			...lines.slice(Math.max(lines.length - after, omitted + 1)),
		].join("\n");
	});
}

function diffCodeLines(diff: string, path: string): CodeLine[] {
	const lines = trimDiffContext(diff).split("\n");
	const gutterWidth = diffGutterWidth(lines);
	const display = lines.map((line) => line.slice(gutterWidth).replace(/\r/gu, "").replace(/\t/gu, "   "));
	const source = display.join("\n");
	const lang = languageFromPath(path, source);
	const highlighted = lang ? highlightCode(source, lang) : display;
	let numberWidth = MIN_NUMBER_WIDTH;
	for (const line of lines) {
		const digits = /^[-+ ] *(\d+)/.exec(line)?.[1];
		if (digits) numberWidth = Math.max(numberWidth, digits.length);
	}
	return lines.map((line, index) => {
		const sign = line.slice(0, 1);
		const rawNumber = line.slice(1, Math.max(1, gutterWidth - 1));
		const digits = /\d/.test(rawNumber) ? rawNumber.trim() : "";
		const number = digits.padStart(numberWidth, " ");
		const plain = display[index];
		if (line === ` ${OMITTED_LINES}`) return { kind: "context", number, code: OMITTED_LINES, codeColor: "dim" };
		if (!digits) return { kind: "context", number, code: plain, codeColor: "muted" };
		if (sign === "-") return { kind: "removed", number, code: plain, codeColor: "toolDiffRemoved" };
		return { kind: sign === "+" ? "added" : "context", number, code: highlighted[index] ?? plain };
	});
}

function diffBackground(color: Color): Color {
	const { h, s } = colorToOkhsl(color);
	return okhslColor(h, s, DIFF_BG_LIGHTNESS);
}

export function renderDiffRows(diff: string, path: string, width: number, theme: Theme): string[] {
	const pad = (line: string) => line + " ".repeat(Math.max(0, width - visibleWidth(line)));
	const addedBg = diffBackground(theme.colors.toolDiffAdded);
	const removedBg = diffBackground(theme.colors.toolDiffRemoved);
	const rows: string[] = [];
	for (const line of diffCodeLines(diff, path)) {
		const gutter = ` ${line.number} `;
		const available = width - gutter.length;
		const code = line.codeColor ? theme.fg(line.codeColor, line.code) : line.code;
		const wrapped = available < 1 || visibleWidth(code) <= available ? [code] : wrapTextWithAnsi(code, available);
		for (const [index, chunk] of wrapped.entries()) {
			const prefix = index === 0 ? theme.fg(GUTTER_COLOR[line.kind], gutter) : " ".repeat(gutter.length);
			const padded = available < 1 ? truncateToWidth(prefix, width, "") : pad(prefix + chunk);
			if (line.kind === "added") rows.push(theme.style(padded, { bg: addedBg }));
			else if (line.kind === "removed") rows.push(theme.style(padded, { bg: removedBg }));
			else rows.push(padded);
		}
	}
	return rows;
}
