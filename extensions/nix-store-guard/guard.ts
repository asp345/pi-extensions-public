import { posix } from "node:path";
import { getDocsPath, getExamplesPath, getPackageDir, getReadmePath } from "@earendil-works/pi-coding-agent";

const STORE_RE = /\/nix\/store(?:\/[^\s'"`;&|<>()]*)?(?=$|[\s'"`;&|<>()])/g;

export function allowedStorePath(path: string): boolean {
	const target = normalizePath(path);
	if (target === normalizePath(getPackageDir()) || target === normalizePath(getReadmePath())) return true;
	return [getDocsPath(), getExamplesPath()].some((dir) => {
		const root = normalizePath(dir);
		return target === root || target.startsWith(`${root}/`);
	});
}

export function commandStorePath(command: string): string | null {
	const accessed = command.match(STORE_RE)?.find((raw) => !allowedStorePath(raw));
	return accessed === undefined ? null : normalizePath(accessed);
}

export function inputStorePath(path: string): string | null {
	if (!path.includes("/nix/store") || allowedStorePath(path)) return null;
	return normalizePath(path);
}

export function storeWarning(path: string): string {
	return `Warning: this call accessed the Nix store (${path}). Do not search or read /nix/store outside ${getDocsPath()}, ${getExamplesPath()}, or ${getReadmePath()}; use \`nix eval\` or other nix CLI commands instead.`;
}

function normalizePath(path: string): string {
	const trimmed = posix.normalize(path).replace(/\/+$/, "");
	return trimmed.length > 0 ? trimmed : "/nix/store";
}
