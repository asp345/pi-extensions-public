import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { stringIds } from "../shared/json.ts";

export const SUBAGENT_MESSAGE = "subagent-message";
export const SUBAGENT_NOTICE = "subagent-notice";
export const AGENTS_SHORTCUT = "ctrl+shift+s";
export const SUBAGENTS_STATE_EVENT = "subagents:state";

export function onRunningAgents(events: ExtensionAPI["events"], handle: (ids: string[]) => void): void {
	events.on(SUBAGENTS_STATE_EVENT, (data) => {
		const ids = stringIds(data, "runningAgentIds");
		if (ids) handle(ids);
	});
}
