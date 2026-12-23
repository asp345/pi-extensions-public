import type { Api, Model } from "@earendil-works/pi-ai";
import type { ExtensionContext, ModelRuntime } from "@earendil-works/pi-coding-agent";

export function modelKey(model: Model<Api>): string {
	return `${model.provider}/${model.id}`;
}

export function runtimeModel(runtime: ModelRuntime, model: Model<Api>): Model<Api> {
	const found = runtime.getModel(model.provider, model.id);
	if (!found) throw new Error(`Subagent model ${modelKey(model)} is unavailable.`);
	return found;
}

export function resolveModel(input: string | undefined, ctx: ExtensionContext): Model<Api> | undefined {
	const trimmed = input?.trim();
	if (!trimmed || trimmed.toLowerCase() === "parent") return ctx.model;
	const models = ctx.modelRegistry.getAvailable();
	const lower = trimmed.toLowerCase();
	let found = models.find((model) => modelKey(model).toLowerCase() === lower);
	if (!found) {
		const matches = models.filter((model) => `${modelKey(model)} ${model.name}`.toLowerCase().includes(lower));
		if (matches.length === 1) found = matches[0];
	}
	if (!found) throw new Error(`Subagent model ${input} is unavailable.`);
	return found;
}

export function availableModelsText(ctx: ExtensionContext): string {
	const models =
		ctx.scopedModels.length > 0 ? ctx.scopedModels.map(({ model }) => model) : ctx.modelRegistry.getAvailable();
	if (models.length === 0) return "No models available.";
	return [
		"Available models for `subagent`. Pass `provider/id` as `model`, or omit it to inherit the parent model.",
		...models.map((model) => `- ${modelKey(model)}${model.name ? ` (${model.name})` : ""}`),
	].join("\n");
}
