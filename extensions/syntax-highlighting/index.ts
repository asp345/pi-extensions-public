import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { type ExtensionAPI, highlightCode } from "@earendil-works/pi-coding-agent";
import { patchOnce } from "../shared/patch.ts";

interface Highlighter {
	getLanguage(name: string): unknown;
	registerLanguage(name: string, grammar: (hljs: Highlighter) => object): void;
	registerAliases(aliases: string[], options: { languageName: string }): void;
}

function builtinHighlighter(): Highlighter {
	const cli = realpathSync(process.argv[1]);
	const dir = join(dirname(cli), "chunks");
	// Pi bundles its own Highlight.js instance in a chunk named by content hash.
	const chunk = readdirSync(dir).find(
		(name) =>
			name.startsWith("chunk-") &&
			name.endsWith(".js") &&
			readFileSync(join(dir, name), "utf8").includes("node_modules/highlight.js/lib/core.js"),
	);
	if (!chunk) throw new Error("Could not locate Highlight.js in the Pi bundle");
	return createRequire(cli)(join(dir, chunk)).require_core();
}

function registerGrammars(): void {
	const hljs = builtinHighlighter();
	const require = createRequire(import.meta.url);
	if (!hljs.getLanguage("lean")) hljs.registerLanguage("lean", require("highlightjs-lean"));
	if (!hljs.getLanguage("zig")) hljs.registerLanguage("zig", require("highlightjs-zig").default);
	hljs.registerAliases(["lean4"], { languageName: "lean" });
	hljs.registerAliases(["rocq"], { languageName: "coq" });
	hljs.registerAliases(["systemverilog", "system-verilog"], { languageName: "verilog" });
}

export default function syntaxHighlighting(pi: ExtensionAPI): void {
	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode === "tui") {
			patchOnce(highlightCode, "syntax-highlighting:grammars", () => {
				registerGrammars();
				return () => {};
			});
		}
	});
}
