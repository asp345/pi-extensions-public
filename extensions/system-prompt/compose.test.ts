import assert from "node:assert/strict";
import { test } from "node:test";
import type { NormalizedBuildSystemPromptOptions } from "@earendil-works/pi-coding-agent";
import { loadAgentRules } from "./agents.ts";
import { composePromptOptions, dedupeGuidelines } from "./compose.ts";

const AGENTS = "# System Instructions\n\nYou are a coding and research agent.\n\nPrefer built-in tools over bash.";
const DOCS = { readme: "/pkg/README.md", docs: "/pkg/docs", examples: "/pkg/examples" };

function options(overrides: Partial<NormalizedBuildSystemPromptOptions> = {}): NormalizedBuildSystemPromptOptions {
	return {
		cwd: "/home/user/proj",
		appendSystemPrompt: "stale appended rules that must be ignored",
		selectedTools: ["read", "bash", "edit", "write"],
		hiddenTools: [],
		toolSnippets: { read: "Read files", bash: "Run commands", web: "Search the web" },
		toolGuidelines: { bash: ["Bash guideline for the test"], web: ["Web guideline for the test"] },
		promptGuidelines: [],
		sections: {},
		contextFiles: [],
		skills: [],
		...overrides,
	};
}

test("uses bundled rules as the custom prompt and ignores appendSystemPrompt", () => {
	const rules = loadAgentRules();
	assert.ok(rules.length > 0);
	const composed = composePromptOptions(options({ customPrompt: "Custom identity." }), rules, DOCS);
	assert.equal(composed.customPrompt, rules);
	assert.equal(composed.appendSystemPrompt, "");
});

test("builds tools, rules, and docs sections from selected tools", () => {
	const { sections } = composePromptOptions(options(), AGENTS, DOCS);
	assert.ok(sections.tools?.includes("- read: Read files"));
	assert.ok(!sections.tools?.includes("web"));
	assert.ok(sections.rules?.includes("- Bash guideline for the test"));
	assert.ok(!sections.rules?.includes("Web guideline for the test"));
	assert.ok(sections.docs?.includes("/pkg/README.md"));
	assert.ok(sections.docs?.includes("/pkg/docs"));
	assert.ok(sections.docs?.includes("/pkg/examples"));
});

test("deduplicates guidelines and preserves distinct wording", () => {
	const kept = dedupeGuidelines(
		["Keep answers short", "keep answers short  ", "Prefer built-in tools over bash.", "Use bash for file listings"],
		AGENTS,
	);
	assert.deepEqual(kept, [
		"Keep answers short",
		"Use bash for file listings",
		"Show file paths clearly when working with files",
	]);
});

test("preserves project context files", () => {
	const contextFiles = [
		{ path: "/proj/AGENTS.md", content: `${AGENTS}\n` },
		{ path: "/proj/local.md", content: "Local rule" },
	];
	const composed = composePromptOptions(options({ contextFiles }), AGENTS, DOCS);
	assert.deepEqual(composed.contextFiles, contextFiles);
});
