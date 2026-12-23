import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { AgentSession } from "@earendil-works/pi-coding-agent";

export type { ThinkingLevel };

export const THINKING_LEVELS = [
	"off",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
] as const satisfies readonly ThinkingLevel[];

export interface StoredAgent {
	version: 2;
	id: string;
	name: string;
	cwd: string;
	model?: string;
	thinking?: ThinkingLevel;
	sessionFile?: string;
	createdAt: number;
	cost: number;
	lastText?: string;
	lastError?: string;
}

export interface AgentRecord extends Omit<StoredAgent, "version"> {
	session?: AgentSession;
	opening?: Promise<AgentSession>;
	closing?: Promise<void>;
	running: boolean;
	runStartedAt?: number;
	activity?: string;
	repliesThisRun: number;
	backgroundTasks: string[];
}

export function isThinkingLevel(value: unknown): value is ThinkingLevel {
	return typeof value === "string" && (THINKING_LEVELS as readonly string[]).includes(value);
}
