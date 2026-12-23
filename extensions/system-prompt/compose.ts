import type { NormalizedBuildSystemPromptOptions } from "@earendil-works/pi-coding-agent";

const FILE_PATHS_GUIDELINE = "Show file paths clearly when working with files";

interface HarnessDocsPaths {
	readme: string;
	docs: string;
	examples: string;
}

export function dedupeGuidelines(guidelines: readonly string[], baseText: string): string[] {
	const base = baseText.toLowerCase();
	const seen = new Set<string>();
	const kept: string[] = [];
	for (const raw of guidelines) {
		const guideline = raw.trim();
		if (!guideline) continue;
		const key = guideline.toLowerCase();
		if (seen.has(key)) continue;
		if (key.length > 20 && base.includes(key)) continue;
		seen.add(key);
		kept.push(guideline);
	}
	if (!seen.has(FILE_PATHS_GUIDELINE.toLowerCase()) && !base.includes(FILE_PATHS_GUIDELINE.toLowerCase())) {
		kept.push(FILE_PATHS_GUIDELINE);
	}
	return kept;
}

function harnessDocsBlock(paths: HarnessDocsPaths): string {
	return `Harness docs (only when the user asks about Pi): README ${paths.readme} | Docs ${paths.docs} | Examples ${paths.examples}`;
}

export function composePromptOptions(
	options: NormalizedBuildSystemPromptOptions,
	agentRules: string,
	docs: HarnessDocsPaths,
): NormalizedBuildSystemPromptOptions {
	const declaredTools = options.selectedTools.filter((name) => !options.hiddenTools.includes(name));
	const visibleTools = declaredTools.filter((name) => options.toolSnippets[name]);
	const tools = [
		visibleTools.length > 0
			? visibleTools.map((name) => `- ${name}: ${options.toolSnippets[name]}`).join("\n")
			: "(none)",
		"",
		"Additional tools may be available.",
	].join("\n");

	const guidelines = dedupeGuidelines(
		[...declaredTools.flatMap((name) => options.toolGuidelines[name] ?? []), ...options.promptGuidelines],
		agentRules,
	);

	return {
		...options,
		customPrompt: agentRules,
		appendSystemPrompt: "",
		sections: {
			...options.sections,
			tools,
			rules: guidelines.map((guideline) => `- ${guideline}`).join("\n"),
			docs: harnessDocsBlock(docs),
		},
	};
}
