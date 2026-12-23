import { execFile } from "node:child_process";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";
import {
	type BashSpawnHook,
	type BashToolDetails,
	type BashToolOptions,
	createBashToolDefinition,
	createLocalBashOperations,
	DEFAULT_MAX_BYTES,
	DEFAULT_MAX_LINES,
	type ExtensionAPI,
	type ExtensionContext,
	getAgentDir,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { isRecord } from "../shared/json.ts";
import { resolveShellOptions } from "../shared/shell.ts";
import { commandBlockReason } from "./guard.ts";
import { type ForegroundTasks, handoffResult } from "./handoff.ts";

const HANDOFF_DESCRIPTION = `Run a shell command in the working directory. With bg=true, return the task ID immediately and notify on completion. Direct calls move to the background after 1 minute. Output keeps the last ${DEFAULT_MAX_LINES} lines or ${DEFAULT_MAX_BYTES / 1024} KB, whichever limit is reached first. If truncated, check the result for the full output path.`;
const execFileAsync = promisify(execFile);
const PI_SHELL_VARIABLES = new Set([
	"PI_SESSION_ID",
	"PI_SESSION_FILE",
	"PI_PROVIDER",
	"PI_MODEL",
	"PI_REASONING_LEVEL",
]);

type EnvironmentChanges = [name: string, value: string | null][];

function applyEnvironment(
	base: NodeJS.ProcessEnv,
	changes: EnvironmentChanges,
	includeAgentBin: boolean,
): NodeJS.ProcessEnv {
	const env = { ...base };
	for (const [name, value] of changes) {
		if (value === null) delete env[name];
		else env[name] = value;
	}
	if (includeAgentBin) {
		const bin = join(getAgentDir(), "bin");
		const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path") ?? "PATH";
		const path = env[pathKey];
		if (!path?.split(delimiter).includes(bin)) env[pathKey] = path ? `${bin}${delimiter}${path}` : bin;
	}
	return env;
}

async function loadDirenv(ctx: ExtensionContext): Promise<EnvironmentChanges> {
	let stdout: string;
	try {
		({ stdout } = await execFileAsync("direnv", ["export", "json"], { cwd: ctx.cwd, encoding: "utf8" }));
	} catch (error) {
		if (!isRecord(error) || typeof error.stderr !== "string" || !error.stderr.includes("is blocked")) return [];
		ctx.ui.notify(".envrc is blocked. Run `direnv allow` to enable it.", "warning");
		// Direnv still exports the changes needed to unload the previous directory.
		stdout = typeof error.stdout === "string" ? error.stdout : "";
	}
	if (!stdout.trim()) return [];
	try {
		const exported: unknown = JSON.parse(stdout);
		if (!isRecord(exported)) return [];
		return Object.entries(exported).filter((entry): entry is [string, string | null] => {
			const value = entry[1];
			return typeof value === "string" || value === null;
		});
	} catch {
		return [];
	}
}

function registerBash(
	pi: ExtensionAPI,
	cwd: string,
	foreground: ForegroundTasks,
	getShellOptions: () => BashToolOptions,
) {
	const builtin = createBashToolDefinition(cwd);
	const parameters = Type.Object({
		...builtin.parameters.properties,
		bg: Type.Optional(Type.Boolean()),
		heartbeat: Type.Optional(
			Type.Number({ description: "First background notification in minutes (default 30, minimum 0.5)." }),
		),
	});
	const started = Type.Object({ id: Type.String(), pid: Type.Union([Type.Number(), Type.Null()]) });
	if (!builtin.outputSchema) throw new Error("Missing Bash output schema");
	pi.registerTool({
		...builtin,
		parameters,
		outputSchema: Type.Union([builtin.outputSchema, started]),
		description: HANDOFF_DESCRIPTION,
		promptGuidelines: [
			...(builtin.promptGuidelines ?? []),
			"Never use the timeout shell command; use the timeout parameter.",
			"Use bg=true for background work. Do not detach processes.",
		],
		async execute(toolCallId, { command, timeout, bg, heartbeat }, signal, onUpdate, ctx) {
			if (signal?.aborted) throw new Error("Command aborted");
			const { runtime } = foreground.session();
			const shellOptions = getShellOptions();
			if (bg) {
				if (!command.trim()) throw new Error("Background command must not be empty.");
				const task = runtime.start(command, ctx.cwd, { ctx, timeout, heartbeat, shellOptions });
				return handoffResult(task, `Started background task ${task.id} (pid ${task.pid})`);
			}
			if (foreground.insideCodemode(toolCallId)) {
				const reason = commandBlockReason(command);
				if (reason !== null) throw new Error(reason);
				return createBashToolDefinition(ctx.cwd, shellOptions).execute(
					toolCallId,
					{ command, timeout },
					signal,
					onUpdate,
					ctx,
				);
			}
			return foreground.run<BashToolDetails | undefined>(
				(forwardUpdate) =>
					runtime.start(command, ctx.cwd, {
						notify: false,
						ctx,
						timeout,
						heartbeat,
						shellOptions,
						onUpdate: forwardUpdate,
					}),
				{
					signal,
					onUpdate,
					keepLog: true,
					missingResult: "Bash stopped before returning a result.",
					onAbort: async (task) => {
						runtime.stop(task.id, "agent");
						await runtime.waitForExit(task.id, undefined);
						const output = runtime.read(task.id);
						throw new Error(output ? `${output}\n\nCommand aborted` : "Command aborted");
					},
				},
			);
		},
	});
}

export function registerHybridBash(pi: ExtensionAPI, foreground: ForegroundTasks): void {
	let changes: EnvironmentChanges = [];
	let toolChanges: EnvironmentChanges = [];
	const spawnHook: BashSpawnHook = (context) =>
		toolChanges.length ? { ...context, env: applyEnvironment(context.env, toolChanges, false) } : context;
	let shellOptions: BashToolOptions = { spawnHook };
	registerBash(pi, process.cwd(), foreground, () => shellOptions);
	pi.on("session_start", async (_event, ctx) => {
		shellOptions = { ...resolveShellOptions(pi), spawnHook };
		changes = await loadDirenv(ctx);
		toolChanges = changes.filter(([name]) => !PI_SHELL_VARIABLES.has(name));
	});
	pi.on("user_bash", () => {
		if (changes.length === 0) return;
		const operations = createLocalBashOperations(resolveShellOptions(pi));
		return {
			operations: {
				exec: (command, cwd, options) =>
					operations.exec(command, cwd, {
						...options,
						env: applyEnvironment(options.env ?? process.env, changes, true),
					}),
			},
		};
	});
}
