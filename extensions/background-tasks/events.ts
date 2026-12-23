import type { BashToolDetails, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { record, stringIds } from "../shared/json.ts";
import type { TaskSnapshot } from "./runtime.ts";

export const BACKGROUND_TASK_MESSAGE = "background-tasks:event";
export const BG_SHORTCUT = "ctrl+shift+b";
export const BACKGROUND_TASKS_STATE_EVENT = "background-tasks:state";

export interface HandoffDetails extends BashToolDetails {
	backgroundTaskId: string;
	backgroundTaskType: TaskSnapshot["type"];
}

export function handoffTaskId(details: unknown): string | undefined {
	const id = record(details)?.backgroundTaskId;
	return typeof id === "string" && id ? id : undefined;
}

export function onRunningTasks(
	events: ExtensionAPI["events"],
	handle: (ids: string[], stoppedByUser: boolean) => void,
): void {
	events.on(BACKGROUND_TASKS_STATE_EVENT, (data) => {
		const ids = stringIds(data, "runningTaskIds");
		if (ids) handle(ids, record(data)?.stoppedByUser === true);
	});
}
