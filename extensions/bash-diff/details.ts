import { isRecord, record } from "../shared/json.ts";

export interface FileChange {
	path: string;
	diff: string;
}

export interface FileChangeDetails {
	fileChanges: FileChange[];
	parallelCalls?: number;
}

export function editResultPath(details: unknown): string | undefined {
	const patch = record(details)?.patch;
	return typeof patch === "string" ? /^--- (.+?)\n\+\+\+ \1\n@@ /su.exec(patch)?.[1] : undefined;
}

export function fileChangesOf(details: unknown): FileChange[] {
	const changes = record(details)?.fileChanges;
	if (!Array.isArray(changes)) return [];
	return changes.filter(
		(change): change is FileChange =>
			isRecord(change) && typeof change.path === "string" && typeof change.diff === "string",
	);
}
