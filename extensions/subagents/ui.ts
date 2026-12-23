import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { openDashboard } from "../shared/dashboard.ts";
import { formatDuration } from "../shared/format.ts";
import { type Column, fitLine } from "../shared/ui.ts";
import { preview } from "./delegation.ts";
import type { SubagentManager } from "./manager.ts";
import { formatAgents } from "./tools.ts";
import type { AgentRecord } from "./types.ts";

export const COMMAND = "agents";
const DETAIL_LINES = 6;

function countsText(records: readonly AgentRecord[], theme: Theme): string {
	const running = records.filter((record) => record.running).length;
	const inactive = records.length - running;
	const parts: string[] = [];
	if (running > 0) parts.push(theme.fg("success", `● ${running} running`));
	if (inactive > 0) parts.push(theme.fg("dim", `○ ${inactive} inactive`));
	return parts.join("  ");
}

function modelLabel(record: AgentRecord): string {
	if (!record.model) return "-";
	const bare = record.model.slice(record.model.lastIndexOf("/") + 1) || record.model;
	return record.thinking && record.thinking !== "off" ? `${bare}:${record.thinking}` : bare;
}

function activityLabel(record: AgentRecord, now: number): string {
	if (record.running) return `${record.activity ?? "Waiting"} · ${formatDuration(now - (record.runStartedAt ?? now))}`;
	if (record.lastError) return `error: ${record.lastError}`;
	return preview(record.lastText) ?? "";
}

function layout(records: readonly AgentRecord[], width: number, now: number): Column[] {
	const cost = records.reduce((size, record) => Math.max(size, `$${record.cost.toFixed(2)}`.length), 4);
	const ageWidth = records.reduce((size, record) => Math.max(size, formatDuration(now - record.createdAt).length), 3);
	const available = Math.max(0, width - cost - ageWidth - 4);
	const desiredModel = records.reduce((size, record) => Math.max(size, visibleWidth(modelLabel(record))), 5);
	const model = Math.min(desiredModel, 32, Math.max(0, available - 12));
	const name = Math.min(28, Math.max(0, available - model - 2));
	const activity = Math.max(0, available - model - name - 4);
	return [
		{ width: name },
		{ width: model },
		{ width: activity },
		{ width: cost, alignEnd: true },
		{ width: ageWidth, alignEnd: true },
	];
}

export class AgentsUI {
	private readonly manager: SubagentManager;

	constructor(manager: SubagentManager) {
		this.manager = manager;
	}

	listText(): string {
		return formatAgents(this.manager.list());
	}

	async open(ctx: ExtensionContext): Promise<void> {
		if (!ctx.hasUI) {
			ctx.ui.notify(this.listText(), "info");
			return;
		}
		await openDashboard(ctx, {
			title: "Subagents",
			inactive: "Inactive",
			headings: ["Session", "Model", "Activity", "Cost", "Age"],
			list: () => this.manager.list(),
			hasRunning: () => this.manager.hasRunningAgents(),
			running: (record) => record.running,
			stop: (record) => this.manager.stop(record, "user"),
			summary: countsText,
			layout,
			row: (record, theme, now) => [
				`${theme.bold(record.running ? "◈" : theme.fg("dim", "•"))} ${record.name}`,
				theme.fg("muted", modelLabel(record)),
				theme.fg("dim", activityLabel(record, now)),
				theme.fg("dim", `$${record.cost.toFixed(2)}`),
				theme.fg("dim", formatDuration(now - record.createdAt)),
			],
			details: (record, theme, width) => {
				const lines = [theme.fg("muted", `${record.name} · ${record.id}`)];
				const detail = record.lastError ? `error: ${record.lastError}` : record.lastText;
				const preview = detail?.trim().slice(0, width * DETAIL_LINES);
				const wrapped = preview ? wrapTextWithAnsi(preview, width) : [];
				for (const line of wrapped.slice(0, DETAIL_LINES)) lines.push(theme.fg("dim", line));
				if (record.sessionFile) lines.push(fitLine(theme.fg("dim", record.sessionFile), width));
				return lines;
			},
		});
	}
}
