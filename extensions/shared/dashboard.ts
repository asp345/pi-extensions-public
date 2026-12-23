import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { matchesKey } from "@earendil-works/pi-tui";
import { type Column, frame, highlight, tableRow } from "./ui.ts";

interface Dashboard<T> {
	title: string;
	inactive: string;
	headings: string[];
	keys?: string;
	maxRows?: number;
	list(): T[];
	hasRunning(): boolean;
	running(item: T): boolean;
	stop(item: T): void;
	move?(): void;
	input?(key: string, item: T): void;
	summary(items: T[], theme: Theme): string;
	layout(items: T[], width: number, now: number): Column[];
	row(item: T, theme: Theme, now: number): string[];
	details(item: T, theme: Theme, width: number): string[];
}

export async function openDashboard<T extends { id: string }>(
	ctx: ExtensionContext,
	view: Dashboard<T>,
): Promise<void> {
	await ctx.ui.custom<undefined>(
		(tui, theme, _keys, done) => {
			let selectedId: string | undefined;
			const ticker = setInterval(() => {
				if (view.hasRunning()) tui.requestRender();
			}, 1000);
			ticker.unref();

			function selection() {
				const { running = [], inactive = [] } = Object.groupBy(view.list(), (item) =>
					view.running(item) ? "running" : "inactive",
				);
				const items = [...running, ...inactive];
				const index = Math.max(
					0,
					items.findIndex((item) => item.id === selectedId),
				);
				const current = items[index];
				selectedId = current?.id;
				return { items, index, current, running: running.length };
			}

			return {
				dispose: () => clearInterval(ticker),
				invalidate() {},
				handleInput(data) {
					if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c") || data === "q") return done(undefined);
					const { items, current, index } = selection();
					if (!current) return;
					const up = matchesKey(data, "up") || data === "k";
					if (up || matchesKey(data, "down") || data === "j") {
						selectedId = items[index + (up ? -1 : 1)]?.id ?? current.id;
						view.move?.();
					} else if (data === "s") view.stop(current);
					else view.input?.(data, current);
					tui.requestRender();
				},
				render(width) {
					const { items, current, index, running } = selection();
					const inner = Math.max(1, width - 3);
					const keys = theme.fg("dim", ["↑/↓ navigate", view.keys, "s stop", "q close"].filter(Boolean).join("   "));
					if (!current)
						return frame([theme.fg("dim", `No ${view.title.toLowerCase()}.`), "", keys], width, theme, view.title);
					const now = Date.now();
					const columns = view.layout(items, inner, now);
					const lines = [view.summary(items, theme), "", theme.bold(tableRow(view.headings, columns))];
					const limit = view.maxRows ?? items.length;
					const start = Math.max(0, Math.min(items.length - limit, index - Math.floor(limit / 2)));
					let section: string | undefined;
					for (const item of items.slice(start, start + limit)) {
						const title = view.running(item) ? `Running (${running})` : `${view.inactive} (${items.length - running})`;
						if (title !== section) lines.push("", theme.fg("muted", title));
						section = title;
						const row = tableRow(view.row(item, theme, now), columns);
						lines.push(item === current ? highlight(row, inner, theme) : row);
					}
					lines.push("", ...view.details(current, theme, inner), "", keys);
					return frame(lines, width, theme, view.title);
				},
			};
		},
		{ overlay: true, overlayOptions: { anchor: "center", width: "90%", maxHeight: "80%" } },
	);
}
