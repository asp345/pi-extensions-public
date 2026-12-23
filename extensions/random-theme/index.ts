import { readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ExtensionAPI, type ExtensionContext, getAgentDir } from "@earendil-works/pi-coding-agent";
import { errorMessage } from "../shared/format.ts";
import { record } from "../shared/json.ts";

import { installLocalTheme, setLocalTheme } from "./local-theme.ts";

const EXCLUDED_THEMES = new Set(["dark", "light", "system"]);
const POOL_FILE = "random-theme.json";

function poolFile(): string {
	// --agent-dir is applied at startup, so the agent directory is read per use, not at module load.
	return join(getAgentDir(), POOL_FILE);
}

interface PoolConfig {
	raw: Record<string, unknown>;
	themes?: string[];
	last?: string;
}

function pickTheme(pool: string[], last: string | undefined): string | undefined {
	if (pool.length === 0) return undefined;
	const lastIndex = last === undefined ? -1 : pool.indexOf(last);
	return pool[(lastIndex + 1) % pool.length];
}

function readConfig(): PoolConfig | undefined {
	let contents: string;
	try {
		contents = readFileSync(poolFile(), "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}

	const raw = record(JSON.parse(contents));
	if (!raw) {
		throw new Error(`expected a JSON object`);
	}
	const themes = raw.themes;
	if (themes !== undefined && (!Array.isArray(themes) || themes.some((name) => typeof name !== "string"))) {
		throw new Error(`expected "themes" to be an array of strings`);
	}
	const last = raw.last;
	if (last !== undefined && typeof last !== "string") {
		throw new Error(`expected "last" to be a theme name`);
	}
	return { raw, themes: themes as string[] | undefined, last };
}

function saveLast(config: PoolConfig | undefined, last: string): void {
	const temporary = `${poolFile()}.${process.pid}.tmp`;
	try {
		writeFileSync(temporary, `${JSON.stringify({ ...config?.raw, last }, null, "\t")}\n`);
		renameSync(temporary, poolFile());
	} catch (error) {
		try {
			unlinkSync(temporary);
		} catch {}
		throw error;
	}
}

function themePool(installed: string[], config: PoolConfig | undefined, ctx: ExtensionContext): string[] {
	if (config?.themes) {
		const pool = config.themes.filter((name) => installed.includes(name));
		if (pool.length === 0 && config.themes.length > 0) {
			ctx.ui.notify(`random-theme: no configured theme is installed`, "warning");
		}
		return pool;
	}

	const names = installed.filter((name) => !EXCLUDED_THEMES.has(name)).sort();
	return names.length > 0 ? names : ["dark", "light"];
}

export default function randomTheme(pi: ExtensionAPI): void {
	installLocalTheme();
	pi.on("session_start", (event, ctx) => {
		if (event.reason === "reload" || ctx.mode !== "tui") return;

		let config: PoolConfig | undefined;
		try {
			config = readConfig();
		} catch (error) {
			ctx.ui.notify(`random-theme: ${poolFile()}: ${errorMessage(error)}`, "error");
			return;
		}

		const installed = ctx.ui.getAllThemes().map((theme) => theme.name);
		const last = config?.last;
		const name = pickTheme(themePool(installed, config, ctx), last);
		if (!name) return;

		const result = setLocalTheme(ctx.ui, name);
		if (!result.success) {
			ctx.ui.notify(`Could not apply theme "${name}": ${result.error}`, "error");
			return;
		}

		if (name === last) return;
		try {
			saveLast(config, name);
		} catch (error) {
			ctx.ui.notify(`random-theme: could not update ${poolFile()}: ${errorMessage(error)}`, "warning");
		}
	});
}
