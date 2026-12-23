import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function expandPath(input: string): string {
	if (input.startsWith("file://")) return fileURLToPath(input);
	if (input === "~" || input.startsWith("~/")) return join(homedir(), input.slice(1));
	return input;
}

export function resolveToolPath(cwd: string, input: string): string {
	return resolve(cwd, expandPath(input));
}
