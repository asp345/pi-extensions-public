import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isRecord } from "../shared/json.ts";

function isResponses(api: string): boolean {
	return api === "openai-responses" || api === "openai-codex-responses";
}

export function registerReasoningFilter(pi: ExtensionAPI): void {
	const dropped = new Map<string, Set<string>>();

	function collect(message: AgentMessage): void {
		if (message.role !== "assistant" || !isResponses(message.api)) return;
		for (const diagnostic of message.diagnostics ?? []) {
			if (diagnostic.type !== "openai_input_transformations") continue;
			const items = diagnostic.details?.transformations;
			if (!Array.isArray(items)) continue;
			const key = `${message.api}:${message.provider}:${message.model}`;
			const ids = dropped.get(key) ?? new Set<string>();
			for (const item of items) {
				if (
					!isRecord(item) ||
					item.type !== "reasoning" ||
					item.action !== "removed" ||
					item.reason !== "prefix_mismatch"
				)
					continue;
				if (typeof item.id === "string" && item.id) ids.add(item.id);
			}
			if (ids.size) dropped.set(key, ids);
		}
	}

	function restore(_event: unknown, ctx: ExtensionContext): void {
		dropped.clear();
		for (const entry of ctx.sessionManager.getBranch()) {
			if (entry.type === "message") collect(entry.message);
		}
	}

	function filter(payload: unknown, model: Model<Api> | undefined) {
		if (!model || !isResponses(model.api)) return;
		const ids = dropped.get(`${model.api}:${model.provider}:${model.id}`);
		if (!ids || !isRecord(payload) || !Array.isArray(payload.input)) return;
		const input = payload.input.filter((item) => {
			if (!isRecord(item) || item.type !== "reasoning") return true;
			if (typeof item.encrypted_content !== "string" || !item.encrypted_content) return true;
			return typeof item.id !== "string" || !ids.has(item.id);
		});
		if (input.length !== payload.input.length) return { ...payload, input };
	}

	pi.on("session_start", restore);
	pi.on("session_tree", restore);
	pi.on("message_end", ({ message }) => collect(message));
	pi.on("before_provider_request", ({ payload }, ctx) => filter(payload, ctx.model));
}
