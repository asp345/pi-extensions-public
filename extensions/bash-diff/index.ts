import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { errorMessage } from "../shared/format.ts";
import { record } from "../shared/json.ts";
import { resolveToolPath } from "../shared/path.ts";
import { editResultPath, type FileChange, type FileChangeDetails } from "./details.ts";
import { captureSnapshot, changedFiles, type GitSnapshot } from "./snapshot.ts";

const SNAPSHOT_TOOLS = new Set(["bash", "codemode"]);
const FILE_MUTATING_TOOLS = new Set(["edit", "write"]);

interface PendingMutation {
	path: string;
	editedPath?: PromiseWithResolvers<string>;
}

interface PendingSnapshot {
	calls: Map<string, FileChange[]>;
	count: number;
	snapshot: Promise<GitSnapshot | undefined>;
	excluded: Set<PendingMutation>;
}

function reportFailure(ctx: ExtensionContext, error: unknown): undefined {
	const message = errorMessage(error);
	ctx.ui.notify(`bash-diff snapshot failed: ${message}`, "warning");
	return undefined;
}

export default function bashDiff(pi: ExtensionAPI): void {
	let pending: PendingSnapshot | undefined;
	const mutations = new Map<string, PendingMutation>();

	pi.on("tool_call", async (event, ctx) => {
		if (event.parentToolCallId || ctx.mode !== "tui") return;
		if (FILE_MUTATING_TOOLS.has(event.toolName)) {
			const path = "path" in event.input ? event.input.path : undefined;
			if (typeof path !== "string") return;
			const mutation: PendingMutation = {
				path: resolveToolPath(ctx.cwd, path),
				editedPath: event.toolName === "edit" ? Promise.withResolvers<string>() : undefined,
			};
			mutations.set(event.toolCallId, mutation);
			pending?.excluded.add(mutation);
			return;
		}
		if (!SNAPSHOT_TOOLS.has(event.toolName)) return;
		if (event.toolName === "bash" && "bg" in event.input && event.input.bg === true) return;
		pending ??= {
			calls: new Map(),
			count: 0,
			snapshot: captureSnapshot(ctx.cwd).catch((error) => reportFailure(ctx, error)),
			excluded: new Set(mutations.values()),
		};
		pending.calls.set(event.toolCallId, []);
		pending.count++;
		await pending.snapshot;
	});

	pi.on("tool_execution_end", (event) => {
		const mutation = mutations.get(event.toolCallId);
		mutation?.editedPath?.resolve(mutation.path);
		mutations.delete(event.toolCallId);
		if (pending?.calls.delete(event.toolCallId) && !pending.calls.size) pending = undefined;
	});

	pi.on("tool_result", async (event, ctx) => {
		if (event.toolName === "edit" && !event.isError) {
			const mutation = mutations.get(event.toolCallId);
			const changes = event.parentToolCallId && pending?.calls.get(event.parentToolCallId);
			if (!mutation && !changes) return;
			const spelling = editResultPath(event.details) ?? event.input.path;
			if (typeof spelling !== "string") return;
			const path = resolveToolPath(ctx.cwd, spelling);
			mutation?.editedPath?.resolve(path);
			const diff = record(event.details)?.diff;
			if (changes && typeof diff === "string" && diff) changes.push({ path, diff });
			return;
		}
		if (!pending || event.parentToolCallId) return;

		const group = pending;
		const fileChanges = group.calls.get(event.toolCallId);
		if (!fileChanges) return;
		group.calls.delete(event.toolCallId);
		const details: FileChangeDetails = { ...record(event.details), fileChanges };
		if (!group.calls.size) {
			pending = undefined;
			const snapshot = await group.snapshot;
			if (snapshot) {
				const excluded = await Promise.all(
					[...group.excluded].map((mutation) => mutation.editedPath?.promise ?? mutation.path),
				);
				const changes = await changedFiles(snapshot, new Set(excluded));
				const gitPaths = new Set(changes.map((change) => change.path));
				// Prefer Git's full before-to-after diff when a nested edit's path is also covered by the snapshot.
				details.fileChanges = [...fileChanges.filter((change) => !gitPaths.has(change.path)), ...changes];
				if (changes.length && group.count > 1) details.parallelCalls = group.count;
			}
		}
		if (details.fileChanges.length) return { details };
	});

	const clear = () => {
		pending = undefined;
		mutations.clear();
	};
	pi.on("agent_end", clear);
	pi.on("session_shutdown", clear);
}
