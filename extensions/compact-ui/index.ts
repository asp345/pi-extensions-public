import {
	AssistantMessageComponent,
	CustomMessageComponent,
	type ExtensionAPI,
	type Theme,
	ToolExecutionComponent,
} from "@earendil-works/pi-coding-agent";
import { type Component, Container, Markdown, MouseRegion, Spacer, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { afterAssistantUpdate, patchOnce } from "../shared/patch.ts";
import { COMPACT_MESSAGE } from "../shared/ui.ts";
import { RUNNING_REFRESH_MS, renderToolRow, rowStatus, type ToolRowState } from "./row.ts";

const PARENT = Symbol.for("compact-ui:parent");
const STARTED_AT = Symbol.for("compact-ui:started-at");
const HEADER_ROW = Symbol.for("compact-ui:header-row");
const RENDER_CACHE = Symbol.for("compact-ui:render-cache");
const RENDERER_CLEANUP = Symbol.for("compact-ui:renderer-cleanup");

interface RenderCache {
	width: number;
	seconds?: number;
	leadingBlank: boolean;
	lines: string[];
}

interface Position {
	parent: Container;
	index: number;
}

interface RowFields {
	argsPending: boolean;
	updateDisplay(): void;
	toolName: string;
	args: unknown;
	cwd: string;
	expanded: boolean;
	executionStarted: boolean;
	isPartial: boolean;
	result?: ToolRowState["result"];
	imageComponents: Component[];
	imageSpacers: Component[];
	ui: { requestRender(): void };
}

function fields(row: ToolExecutionComponent): RowFields {
	return row as unknown as RowFields;
}

function positionOf(component: Component): Position | undefined {
	const position = Reflect.get(component, PARENT) as Position | undefined;
	if (!position) return;
	const children = position.parent.children;
	if (children[position.index] !== component) position.index = children.indexOf(component);
	return position.index < 0 ? undefined : position;
}

function rowState(row: ToolExecutionComponent): ToolRowState {
	const view = fields(row);
	return {
		name: view.toolName,
		args: view.args,
		cwd: view.cwd,
		expanded: view.expanded,
		executionStarted: view.executionStarted,
		isPartial: view.isPartial,
		result: view.result,
		startedAt: Reflect.get(row, STARTED_AT) as number | undefined,
	};
}

function isCompactMessage(row: Component): boolean {
	return row instanceof CustomMessageComponent && row.children.some((child) => Reflect.has(child, COMPACT_MESSAGE));
}

function followsCompactRow(row: Component, width: number): boolean {
	const position = positionOf(row);
	if (!position) return false;
	for (let index = position.index - 1; index >= 0; index -= 1) {
		const sibling = position.parent.children[index];
		if (sibling instanceof ToolExecutionComponent || isCompactMessage(sibling)) return true;
		if (sibling instanceof AssistantMessageComponent && sibling.render(width).length === 0) continue;
		return false;
	}
	return false;
}

function installBasePatches(): () => void {
	const removeAssistantUpdate = afterAssistantUpdate("compact-ui", (component) => {
		const { children } = Reflect.get(component, "contentContainer") as Container;
		for (let index = children.length - 1; index > 0; index -= 1) {
			if (children[index] instanceof MouseRegion && children[index - 1] instanceof Markdown) {
				children.splice(index, 0, new Spacer(1));
			}
		}
	});

	patchOnce(CustomMessageComponent.prototype, "compact-ui:message-patched", (prototype) => {
		const render = prototype.render;
		prototype.render = function (width) {
			const spacer = this.children[0];
			if (spacer instanceof Spacer && isCompactMessage(this)) {
				spacer.setLines(followsCompactRow(this, width) ? 0 : 1);
			}
			return render.call(this, width);
		};
		return () => Reflect.set(prototype, "render", render);
	});

	patchOnce(ToolExecutionComponent.prototype, "compact-ui:base-patched", (prototype) => {
		const baseAddChild = Container.prototype.addChild;
		Container.prototype.addChild = function (this: Container, component: Component): void {
			if (component instanceof ToolExecutionComponent || component instanceof CustomMessageComponent) {
				Reflect.set(component, PARENT, { parent: this, index: this.children.length } satisfies Position);
			}
			baseAddChild.call(this, component);
		};
		const baseMarkExecutionStarted = prototype.markExecutionStarted;
		prototype.markExecutionStarted = function (this: ToolExecutionComponent): void {
			if (!Reflect.has(this, STARTED_AT)) Reflect.set(this, STARTED_AT, Date.now());
			baseMarkExecutionStarted.call(this);
		};
		return () => {
			Container.prototype.addChild = baseAddChild;
			Reflect.set(prototype, "markExecutionStarted", baseMarkExecutionStarted);
		};
	});

	return removeAssistantUpdate;
}

function installRenderer(ui: { readonly theme: Theme }): void {
	const prototype = ToolExecutionComponent.prototype;
	const cleanup = Reflect.get(prototype, RENDERER_CLEANUP) as (() => void) | undefined;
	cleanup?.();
	const running = new Set<ToolExecutionComponent>();
	let ticker: ReturnType<typeof setInterval> | undefined;

	const tick = (): void => {
		let target: RowFields["ui"] | undefined;
		for (const row of running) {
			if (!positionOf(row) || rowStatus(rowState(row)) !== "running") running.delete(row);
			else target = fields(row).ui;
		}
		if (running.size === 0) {
			clearInterval(ticker);
			ticker = undefined;
			return;
		}
		target?.requestRender();
	};

	const updateDisplay = Reflect.get(prototype, "updateDisplay") as (this: ToolExecutionComponent) => void;
	const render = prototype.render;
	const handleMouse = prototype.handleMouse;
	Reflect.set(prototype, "updateDisplay", function (this: ToolExecutionComponent) {
		const view = fields(this);
		view.argsPending = false;
		Reflect.deleteProperty(this, RENDER_CACHE);
		// Pi creates and retires image components in the same method that builds its text renderer.
		if (view.imageComponents.length || view.result?.content.some((part) => part.type === "image")) {
			updateDisplay.call(this);
		}
	});

	Reflect.set(prototype, RENDERER_CLEANUP, () => {
		Reflect.set(prototype, "updateDisplay", updateDisplay);
		prototype.render = render;
		prototype.handleMouse = handleMouse;
		clearInterval(ticker);
		ticker = undefined;
		running.clear();
	});
	prototype.render = function (this: ToolExecutionComponent, width: number): string[] {
		const view = fields(this);
		if (view.argsPending) view.updateDisplay();
		const now = Date.now();
		const leadingBlank = !followsCompactRow(this, width);
		const seconds =
			view.isPartial && view.executionStarted
				? Math.floor((now - (Reflect.get(this, STARTED_AT) ?? now)) / 1000)
				: undefined;
		const cached = Reflect.get(this, RENDER_CACHE) as RenderCache | undefined;
		if (cached?.width === width && cached.leadingBlank === leadingBlank && cached.seconds === seconds)
			return cached.lines;
		const state = rowState(this);
		if (rowStatus(state) === "running") {
			running.add(this);
			if (!ticker) {
				ticker = setInterval(tick, RUNNING_REFRESH_MS);
				ticker.unref?.();
			}
		}
		const lines = renderToolRow(state, ui.theme, width, now);
		if (leadingBlank) lines.unshift("");
		Reflect.set(this, HEADER_ROW, leadingBlank ? 1 : 0);
		if (view.imageComponents.length === 0) {
			Reflect.set(this, RENDER_CACHE, { width, seconds, leadingBlank, lines } satisfies RenderCache);
		} else {
			view.imageComponents.forEach((image, index) => {
				lines.push(...(view.imageSpacers[index]?.render(width) ?? []), ...image.render(width));
			});
		}
		return lines;
	};
	prototype.handleMouse = function (
		this: ToolExecutionComponent,
		event: TuiMouseEvent,
	): ReturnType<ToolExecutionComponent["handleMouse"]> {
		if (event.button !== "left" || (event.type !== "press" && event.type !== "click")) return undefined;
		if (event.y !== Reflect.get(this, HEADER_ROW)) return undefined;
		if (event.type === "click") this.setExpanded(!fields(this).expanded);
		return {
			handled: true,
			render: event.type === "click",
			target: {
				component: this,
				originX: event.screenX - event.x,
				originY: event.screenY - event.y,
				width: event.width,
				height: event.height,
			},
		};
	};
}

function uninstallRenderer(): void {
	const prototype = ToolExecutionComponent.prototype;
	const cleanup = Reflect.get(prototype, RENDERER_CLEANUP) as (() => void) | undefined;
	cleanup?.();
	Reflect.deleteProperty(prototype, RENDERER_CLEANUP);
}

export default function compactUi(pi: ExtensionAPI): void {
	const removeAssistantUpdate = installBasePatches();
	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode === "tui") installRenderer(ctx.ui);
	});
	pi.on("session_shutdown", () => {
		removeAssistantUpdate();
		uninstallRenderer();
	});
}
