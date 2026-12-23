import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { BG_SHORTCUT, onRunningTasks } from "../background-tasks/events.ts";
import { GOAL_STATUS_EVENT, type GoalState } from "../goal/state.ts";
import { fitLine } from "../shared/ui.ts";
import { AGENTS_SHORTCUT, onRunningAgents } from "../subagents/events.ts";

const WIDGET = "activity";
const COLORS = { active: "bashMode", paused: "warning", blocked: "error" } as const;

interface Activity {
	goal?: GoalState["status"];
	bg: number;
	subagents: number;
}

export function activityLine({ goal, bg, subagents }: Activity, theme: Theme, width: number): string {
	const label = (name: string) => theme.fg("accent", name);
	const goalText = goal ? `${label("goal")} ${theme.fg(COLORS[goal], `● ${goal}`)}` : "";
	const running = (name: string, count: number, shortcut?: string) => {
		if (!count) return "";
		const hint = shortcut ? theme.fg("dim", ` · ${shortcut}`) : "";
		return `${label(name)} ${theme.fg("bashMode", `● ${count} running`)}${hint}`;
	};
	for (const hints of [true, false]) {
		const line = [
			goalText,
			running("bg", bg, hints ? BG_SHORTCUT : undefined),
			running("subagents", subagents, hints ? AGENTS_SHORTCUT : undefined),
		]
			.filter(Boolean)
			.join("   ");
		if (visibleWidth(line) <= width) return line;
	}
	const compact = [
		goal && `${label("goal")} ${theme.fg(COLORS[goal], goal)}`,
		bg && `${label("bg")} ${theme.fg("bashMode", String(bg))}`,
		subagents && `${label(width < 31 ? "sub" : "subagents")} ${theme.fg("bashMode", String(subagents))}`,
	];
	return fitLine(compact.filter(Boolean).join(" "), width);
}

export default function statusLine(pi: ExtensionAPI): void {
	const state: Activity = { bg: 0, subagents: 0 };
	let ui: ExtensionContext["ui"] | undefined;
	function refresh() {
		if (!ui) return;
		if (!state.goal && !state.bg && !state.subagents) return ui.setWidget(WIDGET, undefined);
		ui.setWidget(
			WIDGET,
			(_tui, theme) => ({
				render: (width) => [activityLine(state, theme, width)],
				invalidate() {},
			}),
			{ placement: "belowEditor" },
		);
	}
	pi.events.on(GOAL_STATUS_EVENT, (status) => {
		state.goal = status === "active" || status === "paused" || status === "blocked" ? status : undefined;
		refresh();
	});
	onRunningTasks(pi.events, (ids) => {
		state.bg = ids.length;
		refresh();
	});
	onRunningAgents(pi.events, (ids) => {
		state.subagents = ids.length;
		refresh();
	});
	pi.on("session_start", (_event, ctx) => {
		if (ctx.hasUI) ui = ctx.ui;
		refresh();
	});
	pi.on("session_shutdown", () => {
		ui?.setWidget(WIDGET, undefined);
		ui = undefined;
	});
}
