import type { ExtensionAPI, ToolResultEvent } from "@earendil-works/pi-coding-agent";
import { record, text } from "../shared/json.ts";
import { commandStorePath, inputStorePath, storeWarning } from "./guard.ts";

function storeAccess(event: ToolResultEvent): string | null {
	const input = record(event.input) ?? {};
	switch (event.toolName) {
		case "read":
		case "grep":
		case "find":
		case "ls":
			return inputStorePath(text(input.path));
		case "bash":
			return commandStorePath(text(input.command));
		default:
			return null;
	}
}

export default function nixStoreGuard(pi: ExtensionAPI): void {
	pi.on("tool_result", (event) => {
		const path = storeAccess(event);
		if (path === null) return;
		return { content: [...event.content, { type: "text", text: storeWarning(path) }] };
	});
}
