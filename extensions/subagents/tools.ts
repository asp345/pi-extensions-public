import type { AgentToolResult, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { StringEnum } from "../shared/schema.ts";
import { delegationPrompt } from "./delegation.ts";
import type { SubagentManager } from "./manager.ts";
import { availableModelsText, resolveModel } from "./models.ts";
import { type AgentRecord, THINKING_LEVELS } from "./types.ts";

function result(text: string, details: Record<string, unknown>): AgentToolResult<Record<string, unknown>> {
	return { content: [{ type: "text", text }], details };
}

function formatRecord(record: AgentRecord): string {
	const status = record.running ? "running" : "inactive";
	return [
		`${record.name} · ${status}${record.activity ? ` (${record.activity})` : ""}`,
		`ID: ${record.id}`,
		`Model: ${record.model ?? "parent"}${record.thinking ? `:${record.thinking}` : ""}`,
		`Cost: $${record.cost.toFixed(2)}`,
		record.lastError ? `Last error: ${record.lastError}` : "",
	]
		.filter(Boolean)
		.join("\n");
}

export function formatAgents(records: AgentRecord[]): string {
	return records.length ? records.map(formatRecord).join("\n\n") : "No subagents.";
}

export function registerSubagentTools(pi: ExtensionAPI, manager: SubagentManager): void {
	pi.registerTool({
		name: "subagent",
		label: "Subagent",
		description:
			'Manage subagents. "launch" starts one; "configure" changes its name, model, or thinking level; "stop" cancels its run and background tasks while keeping its session; "list" lists subagents; "available_models" lists models for launch; "send_message" steers a running subagent or resumes its session.',
		promptSnippet: "Launch, configure, list, or message subagents",
		promptGuidelines: [
			"Launch subagents only on user request, one per task. Parallel tasks must be independent.",
			"Do not delegate small inspections, routine checks, or work already in progress.",
			"Subagent replies arrive as messages in later turns. Continue other work or end the turn. Do not poll or duplicate delegated work.",
			'Use subagent with action="send_message" for follow-ups in the existing session.',
		],
		parameters: Type.Object({
			action: StringEnum(["launch", "configure", "stop", "list", "available_models", "send_message"]),
			to: Type.Optional(
				Type.String({
					minLength: 1,
					maxLength: 64,
					description: "Subagent name or ID for configure, stop, or send_message.",
				}),
			),
			name: Type.Optional(
				Type.String({ minLength: 1, maxLength: 64, description: "Unique name for launch or new name for configure." }),
			),
			prompt: Type.Optional(
				Type.String({
					minLength: 1,
					maxLength: 30_000,
					description: "Required for launch. Role, objective, constraints, and deliverable.",
				}),
			),
			context: Type.Optional(
				Type.String({
					minLength: 1,
					maxLength: 12_000,
					description:
						"Required for launch. Include relevant paths, symbols, findings, constraints, checks, and commands. Omit task restatements. Parent history is not inherited.",
				}),
			),
			model: Type.Optional(
				Type.String({
					maxLength: 256,
					description: "Provider/model ID or `parent`. Omit to inherit on launch or retain on configure.",
				}),
			),
			thinking: Type.Optional(
				StringEnum(THINKING_LEVELS, { description: "Omit to inherit on launch or retain on configure." }),
			),
			message: Type.Optional(
				Type.String({
					minLength: 1,
					maxLength: 12_000,
					description: "Required for send_message.",
				}),
			),
		}),
		async execute(
			_toolCallId,
			{ action, to, name: rawName, prompt, context, model: requestedModel, thinking, message: rawMessage },
			_signal,
			_onUpdate,
			ctx,
		) {
			const name = rawName?.trim();
			if (action === "launch") {
				if (!name) throw new Error("launch requires a nonblank name.");
				if (!prompt?.trim()) throw new Error("launch requires a nonblank prompt.");
				if (!context?.trim()) throw new Error("launch requires nonblank context.");
				const record = await manager.launch(ctx, {
					name,
					prompt: delegationPrompt(prompt, context, ctx.cwd),
					model: resolveModel(requestedModel, ctx),
					thinking: thinking ?? ctx.thinkingLevel,
				});
				return result(
					`Started subagent ${record.name} (${record.id}) with ${record.model ?? "the parent model"}. Its replies arrive as messages from child:${record.name}. Continue independent work without polling.`,
					{ id: record.id, name: record.name, model: record.model, thinking: record.thinking },
				);
			}

			if (action === "list") {
				const records = manager.list();
				const details = records.length
					? { count: records.length, ids: records.map((record) => record.id) }
					: { count: 0 };
				return result(formatAgents(records), details);
			}

			if (action === "available_models") return result(availableModelsText(ctx), {});

			if (!to?.trim()) throw new Error(`${action} requires a subagent name or ID in to.`);
			const record = manager.requireAgent(to);
			if (action === "stop") {
				const stopped = await manager.stop(record, "parent");
				return result(
					stopped
						? `Stopped subagent ${record.name} and its background tasks.`
						: `Subagent ${record.name} is not running.`,
					{ id: record.id, name: record.name, stopped },
				);
			}

			if (action === "send_message") {
				const message = rawMessage?.trim();
				if (!message) throw new Error("send_message requires a nonblank message.");
				const outcome = await manager.send(ctx, record, message);
				const text =
					outcome === "steered"
						? `Delivered to running subagent ${record.name} as steering.`
						: outcome === "resumed"
							? `Reopened subagent ${record.name} from its session and started a turn.`
							: `Started a new turn in subagent ${record.name}.`;
				return result(`${text} Its replies arrive as messages from child:${record.name}.`, {
					id: record.id,
					name: record.name,
					outcome,
				});
			}

			if (name === "") throw new Error("Subagent name must not be blank.");
			if (name === undefined && requestedModel === undefined && thinking === undefined) {
				throw new Error("Give at least one of name, model, or thinking.");
			}
			const model = requestedModel === undefined ? undefined : resolveModel(requestedModel, ctx);
			const live = await manager.configure(record, { name, model, thinking });
			return result(
				`Configured subagent ${record.name}: ${record.model ?? "parent model"}${record.thinking ? `:${record.thinking}` : ""}. ${live ? "Applies from its next model request." : "Applies when it next runs."}`,
				{ id: record.id, name: record.name, model: record.model, thinking: record.thinking, live },
			);
		},
	});
}
