import { record } from "../shared/json.ts";
import { type AgentRecord, isThinkingLevel, type StoredAgent } from "./types.ts";

export const STATE_KIND = "subagent-state";

export function storeRecord(record: AgentRecord): StoredAgent {
	return {
		version: 2,
		id: record.id,
		name: record.name,
		cwd: record.cwd,
		model: record.model,
		thinking: record.thinking,
		sessionFile: record.sessionFile,
		createdAt: record.createdAt,
		cost: record.cost,
		lastText: record.lastText,
		lastError: record.lastError,
	};
}

export function parseStoredRecord(value: unknown): StoredAgent | undefined {
	const data = record(value);
	if (!data) return undefined;
	if (
		data.version !== 2 ||
		typeof data.id !== "string" ||
		typeof data.name !== "string" ||
		typeof data.cwd !== "string" ||
		typeof data.createdAt !== "number" ||
		typeof data.cost !== "number"
	) {
		return undefined;
	}
	return {
		version: 2,
		id: data.id,
		name: data.name,
		cwd: data.cwd,
		model: optionalString(data.model),
		thinking: isThinkingLevel(data.thinking) ? data.thinking : undefined,
		sessionFile: optionalString(data.sessionFile),
		createdAt: data.createdAt,
		cost: data.cost,
		lastText: optionalString(data.lastText),
		lastError: optionalString(data.lastError),
	};
}

export function restoreRecord(stored: StoredAgent): AgentRecord {
	const { version: _version, ...fields } = stored;
	return { ...fields, running: false, repliesThisRun: 0, backgroundTasks: [] };
}

function optionalString(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}
