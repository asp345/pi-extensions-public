import { type ExtensionAPI, SettingsManager } from "@earendil-works/pi-coding-agent";

export function resolveShellOptions(pi: ExtensionAPI) {
	const { shellPath, shellCommandPrefix } = pi.getSettings();
	return {
		shellPath: shellPath ? SettingsManager.inMemory({ shellPath }).getShellPath() : undefined,
		commandPrefix: shellCommandPrefix,
	};
}
