import type { AgentMessage } from "@earendil-works/pi-agent-core";
import {
	convertToLlm,
	type ExtensionContext,
	type SessionEntry,
	type SessionProjection,
} from "@earendil-works/pi-coding-agent";
import { isRecord } from "../shared/json.ts";

export const EXTENSION = "cached-compaction";

const BOUNDARY_TYPE = "cached-compaction-boundary";
const BOUNDARY_TEXT = "[Retained pre-compaction conversation ends here. New conversation begins below.]";

interface CachedCompactionDetails {
	extension: typeof EXTENSION;
	readFiles: string[];
	modifiedFiles: string[];
	retainedMessages: number;
}

function isCachedDetails(value: unknown): value is CachedCompactionDetails {
	return isRecord(value) && value.extension === EXTENSION && typeof value.retainedMessages === "number";
}

export function cachedDetails(entry: SessionEntry | undefined): CachedCompactionDetails | undefined {
	return entry?.type === "compaction" && isCachedDetails(entry.details) ? entry.details : undefined;
}

export function retainedMessageCount(projection: SessionProjection, firstKeptEntryId: string, endId?: string): number {
	let count = 0;
	let keeping = false;
	for (const { sourceEntry, messages } of projection.entries) {
		if (sourceEntry.id === firstKeptEntryId) keeping = true;
		if (sourceEntry.id === endId) break;
		if (keeping && sourceEntry.type !== "compaction") count += llmMessageCount(messages);
	}
	return count;
}

function llmMessageCount(messages: AgentMessage[]): number {
	return convertToLlm(messages).filter((message) => message.role !== "system").length;
}

export function insertBoundary(messages: AgentMessage[], manager: ExtensionContext["sessionManager"]): AgentMessage[] {
	const summary = messages.findLastIndex((message) => message.role === "compactionSummary");
	if (summary < 0 || messages.some((message) => message.role === "custom" && message.customType === BOUNDARY_TYPE))
		return messages;
	const branch = manager.getBranch();
	const index = branch.findLastIndex((entry) => entry.type === "compaction");
	const entry = branch[index];
	if (entry?.type !== "compaction") return messages;
	const details = cachedDetails(entry);
	if (!details) return messages;
	const retained = branch.slice(index + 1).some((item) => item.type === "context_edit")
		? retainedMessageCount(manager.buildSessionProjection(), entry.firstKeptEntryId, branch[index + 1]?.id)
		: details.retainedMessages;
	let remaining = retained;
	let at = summary + 1;
	while (remaining > 0) {
		const message = messages[at];
		if (!message) {
			throw new Error(`Compaction retained ${retained} messages, but ${remaining} are absent from the context.`);
		}
		remaining -= llmMessageCount([message]);
		at += 1;
	}
	const marker: AgentMessage = {
		role: "custom",
		customType: BOUNDARY_TYPE,
		content: BOUNDARY_TEXT,
		display: false,
		timestamp: 0,
	};
	return [...messages.slice(0, at), marker, ...messages.slice(at)];
}
