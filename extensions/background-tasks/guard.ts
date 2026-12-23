import { createRequire } from "node:module";
import { basename } from "node:path";
import { type ParseArgsOptionsConfig, parseArgs } from "node:util";
import type { Command, CommandArgument, SyntaxNode } from "unbash";

const require = createRequire(import.meta.url);
let parser: typeof import("unbash") | undefined;

function shellParser(): typeof import("unbash") {
	parser ??= require("unbash") as typeof import("unbash");
	return parser;
}

function argumentText(argument: CommandArgument): string {
	return argument.type === "Word" ? argument.value : argument.text;
}

const MAX_SLEEP_SECONDS = 60;
const IDLE_COMMANDS = new Set(["", ":", "true", "false", "exit", "echo", "printf"]);
const DURATION_RE = /^(\d+(?:\.\d+)?)([smhd])?$/;
const SUFFIX_SECONDS: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 };
const GUIDANCE =
	'Do not sleep to wait. Do useful work that does not need background task results, without inventing work. Otherwise end the turn and wait for completion notifications. For an active /goal, call goal alone with action="wait" and reason.';
const PROCESS_POLL_GUIDANCE =
	"Do not poll process names. Wait on the pid instead: bash with bg=true reports the pid at start and notifies when it completes. Find any other pid with pgrep <name> without -f.";
const BRACKET_RE = /\[[^\]]+\]/;

const PGREP_OPTIONS: ParseArgsOptionsConfig = {
	full: { type: "boolean", short: "f" },
	delimiter: { type: "string", short: "d" },
	pgroup: { type: "string", short: "g" },
	group: { type: "string", short: "G" },
	older: { type: "string", short: "O" },
	pid: { type: "string", short: "p" },
	parent: { type: "string", short: "P" },
	session: { type: "string", short: "s" },
	signal: { type: "string" },
	terminal: { type: "string", short: "t" },
	euid: { type: "string", short: "u" },
	uid: { type: "string", short: "U" },
	pidfile: { type: "string", short: "F" },
	runstates: { type: "string", short: "r" },
	queue: { type: "string", short: "q" },
	cgroup: { type: "string" },
	ns: { type: "string" },
	nslist: { type: "string" },
	env: { type: "string" },
};

interface SleepTotal {
	seconds: number;
	unknown: boolean;
}

const ZERO_SLEEP: SleepTotal = { seconds: 0, unknown: false };

function addSleep(a: SleepTotal, b: SleepTotal): SleepTotal {
	return { seconds: a.seconds + b.seconds, unknown: a.unknown || b.unknown };
}

function maxSleep(a: SleepTotal, b: SleepTotal): SleepTotal {
	return { seconds: Math.max(a.seconds, b.seconds), unknown: a.unknown || b.unknown };
}

function literalSeconds(text: string): number | null {
	if (text === "inf" || text === "infinity") return Infinity;
	const match = DURATION_RE.exec(text);
	if (!match) return null;
	const [, amount, unit = "s"] = match;
	return Number(amount) * SUFFIX_SECONDS[unit];
}

function formatSeconds(seconds: number): string {
	return Number.isFinite(seconds) ? `${seconds}s` : "inf";
}

function sleepArgsTotal(node: Command): SleepTotal {
	const args = node.args.map(argumentText);
	if (args[0] === "--") args.shift();
	let seconds = 0;
	for (const arg of args) {
		const value = literalSeconds(arg);
		if (value === null) return { seconds, unknown: true };
		seconds += value;
	}
	return { seconds, unknown: false };
}

function processPollReason(node: Command, name: string): string | null {
	if (name !== "pgrep" && name !== "pkill") return null;
	const { values, positionals } = parseArgs({
		args: node.args.map(argumentText),
		options: PGREP_OPTIONS,
		strict: false,
	});
	if (!values.full) return null;
	const unsafe = positionals.find((pattern) => !BRACKET_RE.test(pattern));
	if (unsafe === undefined) return null;
	const sample = unsafe.length > 80 ? `${unsafe.slice(0, 80)}...` : unsafe;
	return `Blocked: ${name} -f "${sample}" matches the watching shell itself and never clears. ${PROCESS_POLL_GUIDANCE}`;
}

export function commandBlockReason(command: string): string | null {
	const { forEachChild, parse } = shellParser();
	let poll: string | null = null;
	let hasSleep = false;
	let hasWork = false;

	const inspect = (node: SyntaxNode): SleepTotal => {
		if (node.type === "Command") {
			const name = basename(node.name?.value ?? "");
			if (name === "sleep") {
				hasSleep = true;
				return sleepArgsTotal(node);
			}
			poll ??= processPollReason(node, name);
			hasWork ||= !IDLE_COMMANDS.has(name);
		} else if (node.type === "Redirect") {
			hasWork ||= node.operator !== ">&" && node.operator !== "<&" && node.target?.value !== "/dev/null";
		} else if (
			node.type === "TestCommand" ||
			node.type === "ArithmeticCommand" ||
			node.type === "SimpleExpansion" ||
			node.type === "ParameterExpansion" ||
			node.type === "ArithmeticExpansion" ||
			node.type === "Glob" ||
			node.type === "ExtendedGlob"
		) {
			hasWork = true;
		}
		if (node.type === "If") {
			let branch = inspect(node.then);
			let elifPrefix = ZERO_SLEEP;
			for (const item of node.elif) {
				elifPrefix = addSleep(elifPrefix, inspect(item.clause));
				branch = maxSleep(branch, addSleep(elifPrefix, inspect(item.then)));
			}
			if (node.else) branch = maxSleep(branch, addSleep(elifPrefix, inspect(node.else)));
			return addSleep(inspect(node.clause), branch);
		}
		if (node.type === "Case") {
			let branch = ZERO_SLEEP;
			let carry = ZERO_SLEEP;
			for (const item of node.items) {
				const body = addSleep(carry, inspect(item.body));
				if (item.terminator === ";&" || item.terminator === ";;&") {
					carry = body;
				} else {
					branch = maxSleep(branch, body);
					carry = ZERO_SLEEP;
				}
			}
			return addSleep(inspect(node.word), maxSleep(branch, carry));
		}
		let total = ZERO_SLEEP;
		forEachChild(node, (child) => {
			total = addSleep(total, inspect(child));
		});
		return total;
	};

	const sleep = inspect(parse(command));
	if (sleep.unknown) return `Blocked: sleep with unevaluable arguments. ${GUIDANCE}`;
	if (sleep.seconds > MAX_SLEEP_SECONDS) {
		return `Blocked: sleep ${formatSeconds(sleep.seconds)} (max ${MAX_SLEEP_SECONDS}s). ${GUIDANCE}`;
	}
	if (hasSleep && !hasWork) return `Blocked: command only waits. ${GUIDANCE}`;
	return poll;
}
