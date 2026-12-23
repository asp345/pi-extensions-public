import { type AgentLoopConfig, type AgentMessage, DEFAULT_AGENT_IDENTITY } from "@earendil-works/pi-agent-core";
import { type AssistantMessage, mergeClientIdentity, normalizeContext } from "@earendil-works/pi-ai";
import { AgentSession, type ExtensionContext } from "@earendil-works/pi-coding-agent";

type Sessions = WeakMap<ExtensionContext["sessionManager"], AgentSession>;
const SESSIONS = Symbol.for("cached-compaction:sessions");

// ExtensionContext exposes the session manager but not the agent's request pipeline.
export function trackSessions(): Sessions {
	const prototype = AgentSession.prototype;
	const existing = Reflect.get(prototype, SESSIONS) as Sessions | undefined;
	if (existing) return existing;
	const sessions: Sessions = new WeakMap();
	type Bind = (this: AgentSession, runner: AgentSession["extensionRunner"]) => void;
	const bind = Reflect.get(prototype, "_bindExtensionCore") as Bind;
	Reflect.set(prototype, "_bindExtensionCore", function (this: AgentSession, runner: AgentSession["extensionRunner"]) {
		bind.call(this, runner);
		sessions.set(this.sessionManager, this);
	});
	Reflect.set(prototype, SESSIONS, sessions);
	return sessions;
}

export async function requestSummary(
	session: AgentSession,
	messages: AgentMessage[],
	prompt: string,
	signal: AbortSignal,
): Promise<AssistantMessage> {
	const { agent, routedModel } = session;
	const config: AgentLoopConfig = Reflect.get(agent, "createLoopConfig").call(agent);
	const model = routedModel?.model ?? config.model;
	const thinking = routedModel?.thinkingLevel ?? config.reasoning;
	const transcript: AgentMessage[] = [
		...messages,
		{ role: "user", content: [{ type: "text", text: prompt }], timestamp: Date.now() },
	];
	const transformed = config.transformContext ? await config.transformContext(transcript, signal) : transcript;
	const context = normalizeContext({ messages: await config.convertToLlm(transformed) });
	const apiKey = await config.getApiKey?.(model.provider);
	signal.throwIfAborted();
	const stream = await agent.streamFunction(model, context, {
		...config,
		signal,
		apiKey,
		reasoning: thinking === "off" ? undefined : thinking,
		identity: mergeClientIdentity(DEFAULT_AGENT_IDENTITY, config.identity),
	});
	return stream.result();
}
