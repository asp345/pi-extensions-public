import { type ExtensionAPI, InteractiveMode } from "@earendil-works/pi-coding-agent";
import { patchOnce } from "../shared/patch.ts";

interface ThinkingDisplay {
	hideThinkingBlock: boolean;
	hiddenThinkingLabel: string;
	setHiddenThinkingLabel(label?: string): void;
	updateThinkingBlockVisibility(): void;
}

function hideThinking(display: ThinkingDisplay): void {
	if (display.hiddenThinkingLabel) display.setHiddenThinkingLabel("");
	if (display.hideThinkingBlock) return;
	display.hideThinkingBlock = true;
	display.updateThinkingBlockVisibility();
}

function installPatch(): void {
	patchOnce(InteractiveMode.prototype, "thinking-hidden:defaults", (prototype) => {
		const applySettings = Reflect.get(prototype, "applyRuntimeSettings") as (this: ThinkingDisplay) => void;
		Reflect.set(prototype, "applyRuntimeSettings", function (this: ThinkingDisplay) {
			applySettings.call(this);
			hideThinking(this);
		});
		return () => Reflect.set(prototype, "applyRuntimeSettings", applySettings);
	});

	patchOnce(InteractiveMode.prototype, "thinking-hidden:startup", (prototype) => {
		const renderInitial = Reflect.get(prototype, "renderInitialMessages") as (this: ThinkingDisplay) => void;
		Reflect.set(prototype, "renderInitialMessages", function (this: ThinkingDisplay) {
			hideThinking(this);
			renderInitial.call(this);
		});
		return () => Reflect.set(prototype, "renderInitialMessages", renderInitial);
	});
}

export default function thinkingHidden(pi: ExtensionAPI): void {
	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode === "tui") installPatch();
	});
}
