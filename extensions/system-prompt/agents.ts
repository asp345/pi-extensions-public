import { existsSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

const AGENT_RULES_PATH = fileURLToPath(new URL("./SYSTEM.txt", import.meta.url));
const NIXOS_MARKER = "/etc/NIXOS";
const PLATFORM_LINE = /^(nixos|other): /u;

function renderAgentRules(text: string, nixos: boolean): string {
	return text
		.split("\n")
		.flatMap((line) => {
			const platform = PLATFORM_LINE.exec(line);
			if (!platform) return [line];
			return (platform[1] === "nixos") === nixos ? [line.slice(platform[0].length)] : [];
		})
		.join("\n")
		.trim();
}

let cache: { mtime: bigint; ctime: bigint; ino: bigint; rules: string } | undefined;

export function loadAgentRules(): string {
	const { mtimeNs: mtime, ctimeNs: ctime, ino } = statSync(AGENT_RULES_PATH, { bigint: true });
	if (cache?.mtime === mtime && cache.ctime === ctime && cache.ino === ino) return cache.rules;
	const rules = renderAgentRules(readFileSync(AGENT_RULES_PATH, "utf-8"), existsSync(NIXOS_MARKER));
	cache = { mtime, ctime, ino, rules };
	return rules;
}
