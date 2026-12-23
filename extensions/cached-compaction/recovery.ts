import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export function registerLengthRecovery(pi: ExtensionAPI): void {
	let truncatedId: string | undefined;
	let failed = false;

	pi.on("turn_end", ({ message, messageEntryId }) => {
		truncatedId =
			message.role === "assistant" &&
			message.stopReason === "length" &&
			!message.content.some((part) => part.type === "toolCall")
				? messageEntryId
				: undefined;
		failed = false;
	});
	pi.on("session_compact_failed", (event) => {
		if (event.reason === "overflow") failed = true;
	});
	pi.on("session_compact", () => {
		truncatedId = undefined;
	});
	pi.on("agent_before_settle", (event) => {
		const targetId = truncatedId;
		truncatedId = undefined;
		if (!targetId || event.outcome !== "completed") return;
		const { contextEntries, canContinue } = event.context;
		const target = contextEntries.find(({ sourceEntry }) => sourceEntry.id === targetId);
		if (!target || target.messages.length > 0) return;
		const entry = target.sourceEntry;
		if (entry.type !== "message" || entry.message.role !== "assistant") return;

		// Pi omits a length-limited response before checking whether there is enough history to compact.
		if (!failed && canContinue) return { continue: true };
		return {
			entries: [...event.entries, { type: "context_edit", targetId, replacement: { content: entry.message.content } }],
		};
	});
}
