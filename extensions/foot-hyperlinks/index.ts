import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { patchOnce } from "../shared/patch.ts";

export default function footHyperlinks(): void {
	if (!/^foot(?:-direct)?$/u.test(process.env.TERM ?? "") || process.env.TMUX) return;

	patchOnce(SettingsManager.prototype, "foot-hyperlinks", (prototype) => {
		const getOverrides = prototype.getTerminalCapabilityOverrides;
		prototype.getTerminalCapabilityOverrides = function () {
			const overrides = getOverrides.call(this);
			if (process.env.PI_HYPERLINKS === undefined) overrides.hyperlinks ??= true;
			return overrides;
		};
		return () => Reflect.set(prototype, "getTerminalCapabilityOverrides", getOverrides);
	});
}
