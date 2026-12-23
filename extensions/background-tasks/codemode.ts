import { createCodemodeExtension, type ExtensionAPI, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { record, text } from "../shared/json.ts";
import type { ForegroundTasks } from "./handoff.ts";

const DESCRIPTION =
	"The whole script moves to the background after 1 minute. Bash calls inside it wait unless bg=true.";

export function registerHybridCodemode(pi: ExtensionAPI, foreground: ForegroundTasks): void {
	createCodemodeExtension()({
		...pi,
		appendEntry: (type, data) => foreground.session().appendEntry(type, data),
		getAllTools: () => foreground.session().getAllTools(),
		getPendingNamespaces: () => foreground.session().bindings?.pi.getPendingNamespaces() ?? [],
		registerTool: (original) => {
			const definition = original as unknown as ToolDefinition;
			pi.registerTool({
				...definition,
				description: `${definition.description}\n\n${DESCRIPTION}`,
				prepareLoadout: (loadout) => {
					const changes = definition.prepareLoadout?.(loadout);
					return {
						...changes,
						descriptions: {
							...changes?.descriptions,
							codemode: `${changes?.descriptions?.codemode ?? definition.description}\n\n${DESCRIPTION}`,
						},
					};
				},
				execute(toolCallId, params, signal, onUpdate, ctx) {
					const session = foreground.session();
					return foreground.run(
						(forwardUpdate) =>
							session.runtime.startOperation(text(record(params)?.code), ctx.cwd, async (taskSignal) => {
								session.codemodeCalls.add(toolCallId);
								try {
									const context = session.toolContext(toolCallId, taskSignal, ctx);
									return await definition.execute(toolCallId, params, taskSignal, forwardUpdate, context);
								} finally {
									session.codemodeCalls.delete(toolCallId);
								}
							}),
						{
							signal,
							onUpdate,
							missingResult: "Codemode stopped before returning a result.",
						},
					);
				},
			});
		},
	});
}
