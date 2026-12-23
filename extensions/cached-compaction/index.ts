import { AsyncLocalStorage } from "node:async_hooks";
import { type AssistantMessage, contentText } from "@earendil-works/pi-ai";
import {
	calculateContextTokens,
	type ExtensionAPI,
	type SessionBeforeCompactEvent,
	type SessionBeforeCompactResult,
	type SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { errorMessage } from "../shared/format.ts";
import { cachedDetails, EXTENSION, insertBoundary, retainedMessageCount } from "./boundary.ts";
import { summaryPrompt } from "./prompts.ts";
import { registerReasoningFilter } from "./reasoning.ts";
import { registerLengthRecovery } from "./recovery.ts";
import { requestSummary, trackSessions } from "./request.ts";

export default function cachedCompaction(pi: ExtensionAPI): void {
	const sessions = trackSessions();
	const useDefaultCompaction = new AsyncLocalStorage<true>();
	let pending: AssistantMessage | undefined;
	registerReasoningFilter(pi);
	registerLengthRecovery(pi);
	pi.on("context_with_system", (event, ctx) => {
		const messages = insertBoundary(event.messages, ctx.sessionManager);
		if (messages !== event.messages) return { messages };
	});
	pi.registerCommand("compact-trim", {
		description: "Use Pi's built-in compaction with truncated tool results",
		handler: async (args, ctx) => {
			await ctx.waitForIdle();
			await new Promise<void>((resolve) => {
				const done = () => resolve();
				useDefaultCompaction.run(true, () => {
					ctx.compact({ customInstructions: args.trim() || undefined, onComplete: done, onError: done });
				});
			});
		},
	});
	pi.on("session_before_compact", async (event, ctx) => {
		if (event.reason === "overflow" || (event.reason === "manual" && useDefaultCompaction.getStore())) return;
		if (event.signal.aborted) return { cancel: true };
		const session = sessions.get(ctx.sessionManager);
		if (!session) {
			ctx.ui.notify("Compaction session is unavailable.", "error");
			return { cancel: true };
		}
		try {
			const projection = ctx.sessionManager.buildSessionProjection();
			const retained = retainedMessageCount(projection, event.preparation.firstKeptEntryId);
			const prompt = summaryPrompt(event.preparation.previousSummary, event.customInstructions);
			pending = await requestSummary(session, projection.messages, prompt, event.signal);
			if (event.signal.aborted || pending.stopReason === "aborted") return { cancel: true };
			return summaryResult(event, pending, retained);
		} catch (error) {
			if (!event.signal.aborted) {
				session.extensionRunner.emitError({ extensionPath: EXTENSION, event: event.type, error: errorMessage(error) });
			}
			// Pi treats a thrown hook error as permission to run its built-in summarizer.
			return { cancel: true };
		}
	});
	pi.on("session_compact", () => {
		pending = undefined;
	});
	pi.on("session_compact_failed", () => {
		const response = pending;
		pending = undefined;
		if (!response) return;
		const { usage, provider, model, responseModel } = response;
		if (calculateContextTokens(usage) || usage.cost.total) {
			pi.appendUsage({ kind: "compaction", provider, model: responseModel ?? model, usage });
		}
	});
}

function summaryResult(
	{ preparation, branchEntries }: SessionBeforeCompactEvent,
	response: AssistantMessage,
	retainedMessages: number,
): SessionBeforeCompactResult {
	if (response.stopReason !== "stop") {
		throw new Error(`Compaction failed (${response.stopReason}): ${response.errorMessage ?? "no error message"}`);
	}
	if (response.content.some((block) => block.type === "toolCall"))
		throw new Error("Compaction attempted to call a tool.");
	const text = contentText(response.content, "").trim();
	if (!text) throw new Error("Compaction returned an empty summary.");

	const { readFiles, modifiedFiles } = fileLists(preparation.fileOps, branchEntries);
	const sections = [text];
	if (readFiles.length > 0) sections.push(`<read-files>\n${readFiles.join("\n")}\n</read-files>`);
	if (modifiedFiles.length > 0) sections.push(`<modified-files>\n${modifiedFiles.join("\n")}\n</modified-files>`);
	return {
		compaction: {
			summary: sections.join("\n\n"),
			firstKeptEntryId: preparation.firstKeptEntryId,
			tokensBefore: preparation.tokensBefore,
			usage: response.usage,
			details: { extension: EXTENSION, readFiles, modifiedFiles, retainedMessages },
		},
	};
}

function fileLists(
	fileOps: { read: Set<string>; written: Set<string>; edited: Set<string> },
	branch: readonly SessionEntry[],
): { readFiles: string[]; modifiedFiles: string[] } {
	const previous = cachedDetails(branch.findLast((entry) => entry.type === "compaction"));
	const modified = new Set([...fileOps.written, ...fileOps.edited, ...(previous?.modifiedFiles ?? [])]);
	const read = new Set([...fileOps.read, ...(previous?.readFiles ?? [])]);
	return {
		readFiles: [...read].filter((path) => !modified.has(path)).sort(),
		modifiedFiles: [...modified].sort(),
	};
}
