import { basename } from "node:path";
import { getLanguageFromPath } from "@earendil-works/pi-coding-agent";

const LANGUAGE_EXTENSIONS: Record<string, string[]> = {
	ada: ["adb", "ads"],
	bash: ["envrc", "bashrc", "zshrc", "ksh"],
	clojure: ["cljs", "cljc", "edn"],
	dockerfile: ["containerfile"],
	erlang: ["hrl"],
	fsharp: ["fsx", "fsi"],
	glsl: ["vert", "frag"],
	haskell: ["lhs"],
	ini: ["cfg"],
	json: ["jsonc", "ipynb", "geojson", "webmanifest"],
	julia: ["jl"],
	lisp: ["el"],
	llvm: ["ll"],
	markdown: ["mdx"],
	nsis: ["nsi"],
	ocaml: ["mli"],
	powershell: ["psm1", "psd1"],
	python: ["pyi"],
	ruby: ["rake", "gemfile", "rakefile"],
	scala: ["sbt"],
	scheme: ["scm", "ss"],
	typescript: ["mts", "cts"],
	vhdl: ["vhd"],
	zig: ["zon"],
};

const EXTENSION_LANGUAGE = new Map(
	Object.entries(LANGUAGE_EXTENSIONS).flatMap(([language, extensions]) =>
		extensions.map((extension) => [extension, language] as const),
	),
);

export function languageFromPath(path: string, source: string): string | undefined {
	const name = basename(path);
	const dot = name.lastIndexOf(".");
	const extension = dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
	if (extension === "v") {
		if (/^\s*(?:(?:From\s+[\w.]+\s+)?Require\b|(?:Proof|Qed|Defined|Admitted)\s*\.)/mu.test(source)) return "coq";
		if (/^\s*(?:endmodule\b|module\s+\w+\s*[#(;]|`(?:timescale|include|default_nettype)\b)/mu.test(source)) {
			return "verilog";
		}
		return;
	}
	return EXTENSION_LANGUAGE.get(extension) ?? getLanguageFromPath(name) ?? (dot > 0 ? extension : undefined);
}
