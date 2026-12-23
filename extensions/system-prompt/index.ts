import {
	AgentSession,
	type ExtensionAPI,
	type ExtensionCommandContext,
	getDocsPath,
	getExamplesPath,
	getReadmePath,
	type NormalizedBuildSystemPromptOptions,
} from "@earendil-works/pi-coding-agent";
import { patchOnce } from "../shared/patch.ts";
import { loadAgentRules } from "./agents.ts";
import { composePromptOptions } from "./compose.ts";

interface SessionInternals {
	_baseSystemPromptOptions: NormalizedBuildSystemPromptOptions;
}

type RebuildSystemPrompt = (this: AgentSession, toolNames: string[]) => void;

function installRebuildPatch(): void {
	patchOnce(AgentSession.prototype, "system-prompt:rebuild-patched", (prototype) => {
		const baseRebuild = Reflect.get(prototype, "_rebuildSystemPrompt") as RebuildSystemPrompt;
		const rebuild: RebuildSystemPrompt = function (toolNames) {
			baseRebuild.call(this, toolNames);
			const internals = this as unknown as SessionInternals;
			internals._baseSystemPromptOptions = composePromptOptions(internals._baseSystemPromptOptions, loadAgentRules(), {
				readme: getReadmePath(),
				docs: getDocsPath(),
				examples: getExamplesPath(),
			});
		};
		Reflect.set(prototype, "_rebuildSystemPrompt", rebuild);
		return () => Reflect.set(prototype, "_rebuildSystemPrompt", baseRebuild);
	});
}

function reportSystemPrompt(ctx: ExtensionCommandContext): string {
	const prompt = ctx.getSystemPrompt();
	const options = ctx.getSystemPromptOptions();
	const sections = [...prompt.matchAll(/^<([a-z][a-z0-9_-]*)>$/gmu)].map((match) => match[1]);
	const rules = (options.sections?.rules ?? "").split("\n").filter(Boolean);
	return [
		`length: ${prompt.length} chars`,
		`starts with SYSTEM.txt rules: ${Boolean(options.customPrompt && prompt.startsWith(options.customPrompt))}`,
		`sections: ${sections.join(", ") || "(none)"}`,
		`tools: ${options.selectedTools?.length ?? 0} selected`,
		`rules: ${rules.length} guidelines`,
		`contextFiles: ${(options.contextFiles ?? []).map((file) => file.path).join(", ") || "(none)"}`,
		`skills: ${(options.skills ?? []).map((skill) => skill.name).join(", ") || "(none)"}`,
	].join("\n");
}

export default function systemPromptExtension(pi: ExtensionAPI): void {
	loadAgentRules();
	installRebuildPatch();

	pi.registerCommand("system-prompt", {
		description: "Show how the current system prompt was composed",
		handler: async (_args, ctx) => {
			ctx.ui.notify(reportSystemPrompt(ctx), "info");
		},
	});
}
