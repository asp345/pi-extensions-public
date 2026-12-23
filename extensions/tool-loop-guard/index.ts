import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { callKey, LoopGuard, loopBlockReason } from "./guard.ts";

export default function toolLoopGuard(pi: ExtensionAPI): void {
	const guard = new LoopGuard();
	const pending = new Map<string, string>();

	pi.on("before_agent_start", () => guard.reset());

	pi.on("message_end", (event) => {
		const { message } = event;
		if (message.role !== "assistant") return;
		const hasText = message.content.some((block) => block.type === "text" && block.text.trim().length > 0);
		const hasToolCall = message.content.some((block) => block.type === "toolCall");
		if (hasText && !hasToolCall) guard.reset();
	});

	pi.on("tool_call", (event) => {
		const key = callKey(event.toolName, event.input);
		const distinct = guard.cycleSize(key);
		if (distinct !== undefined) return { block: true, reason: loopBlockReason(distinct) };
		pending.set(event.toolCallId, key);
	});

	pi.on("tool_result", (event) => {
		const key = pending.get(event.toolCallId);
		if (key !== undefined) guard.record(key);
	});
	pi.on("tool_execution_end", (event) => {
		pending.delete(event.toolCallId);
	});
}
