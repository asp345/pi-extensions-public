import { InteractiveMode } from "@earendil-works/pi-coding-agent";
import { patchOnce } from "../shared/patch.ts";

interface StatusIndicator {
	kind: string;
	intervalMs: number;
	start(): void;
}

export default function workingSpinner(): void {
	patchOnce(InteractiveMode.prototype, "working-spinner:patched", (prototype) => {
		const showStatusIndicator = Reflect.get(prototype, "showStatusIndicator") as (
			this: InteractiveMode,
			indicator: StatusIndicator,
		) => void;

		Reflect.set(prototype, "showStatusIndicator", function (this: InteractiveMode, indicator: StatusIndicator) {
			if (indicator.kind === "working") {
				indicator.intervalMs = 200;
				indicator.start();
			}
			showStatusIndicator.call(this, indicator);
		});
		return () => Reflect.set(prototype, "showStatusIndicator", showStatusIndicator);
	});
}
