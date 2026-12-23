import { AssistantMessageComponent } from "@earendil-works/pi-coding-agent";

const TOKEN = Symbol();
const ASSISTANT_UPDATES = Symbol.for("pi-config:assistant-updates");

type AssistantUpdate = (component: AssistantMessageComponent) => void;

interface AssistantUpdateState {
	handlers: Map<string, AssistantUpdate>;
	original: AssistantMessageComponent["updateContent"];
}

export function afterAssistantUpdate(key: string, update: AssistantUpdate): () => void {
	const prototype = AssistantMessageComponent.prototype;
	const previous = Reflect.get(prototype, ASSISTANT_UPDATES) as AssistantUpdateState | undefined;
	const state: AssistantUpdateState = previous ?? {
		handlers: new Map<string, AssistantUpdate>(),
		original: prototype.updateContent,
	};
	if (!previous) {
		Reflect.set(prototype, ASSISTANT_UPDATES, state);
		prototype.updateContent = function (message, isStreaming) {
			state.original.call(this, message, isStreaming);
			for (const handler of state.handlers.values()) handler(this);
		};
	}
	state.handlers.set(key, update);
	return () => {
		if (state.handlers.get(key) !== update) return;
		state.handlers.delete(key);
		if (state.handlers.size === 0) {
			prototype.updateContent = state.original;
			Reflect.deleteProperty(prototype, ASSISTANT_UPDATES);
		}
	};
}

interface PatchState {
	token: symbol;
	cleanup: () => void;
}

export function patchOnce<T extends object>(prototype: T, key: string, install: (prototype: T) => () => void): void {
	const flag = Symbol.for(key);
	const previous = Reflect.get(prototype, flag) as PatchState | undefined;
	if (previous) {
		if (previous.token === TOKEN) return;
		previous.cleanup();
	}
	const cleanup = install(prototype);
	Reflect.set(prototype, flag, { token: TOKEN, cleanup } satisfies PatchState);
}
