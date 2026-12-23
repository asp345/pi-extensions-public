import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { messageLines, type StatusMarker } from "../shared/ui.ts";
import { childMessagePrefix, type NoticeKind, noticePrefix } from "./delegation.ts";
import { AGENTS_SHORTCUT, SUBAGENT_MESSAGE, SUBAGENT_NOTICE, SUBAGENTS_STATE_EVENT } from "./events.ts";
import { SubagentManager } from "./manager.ts";
import { parseStoredRecord, restoreRecord, STATE_KIND, storeRecord } from "./state.ts";
import { registerSubagentTools } from "./tools.ts";
import type { StoredAgent } from "./types.ts";
import { AgentsUI, COMMAND } from "./ui.ts";

interface MessageDetails {
	id: string;
	name: string;
}

interface NoticeDetails extends MessageDetails {
	kind: NoticeKind;
}

const NOTICES: Record<NoticeKind, { marker: StatusMarker; status: string }> = {
	"no-reply": { marker: "done", status: "finished" },
	failed: { marker: "failed", status: "failed" },
	cancelled: { marker: "stopped", status: "stopped" },
	interrupted: { marker: "stopped", status: "interrupted" },
};

export default function subagents(pi: ExtensionAPI): void {
	let publishedRunning: string | undefined;
	const manager = new SubagentManager({
		changed: () => {
			const runningAgentIds = manager
				.list()
				.filter((record) => record.running)
				.map((record) => record.id);
			const key = runningAgentIds.join(",");
			if (key === publishedRunning) return;
			publishedRunning = key;
			pi.events.emit(SUBAGENTS_STATE_EVENT, { runningAgentIds });
		},
		persist: (record) => pi.appendEntry(STATE_KIND, storeRecord(record)),
		message: (record, message) =>
			pi.sendMessage<MessageDetails>(
				{
					customType: SUBAGENT_MESSAGE,
					content: childMessagePrefix(record.name) + message.trim(),
					display: true,
					details: { id: record.id, name: record.name },
				},
				{ deliverAs: "steer", triggerTurn: true },
			),
		usage: (record, message) =>
			pi.appendUsage({
				kind: "subagent",
				provider: message.provider,
				model: message.responseModel ?? message.model,
				usage: message.usage,
				note: record.name,
			}),
		notice: (record, kind, body) =>
			pi.sendMessage<NoticeDetails>(
				{
					customType: SUBAGENT_NOTICE,
					content: noticePrefix(kind, record.name, Boolean(body)) + (body ?? ""),
					display: true,
					details: { id: record.id, name: record.name, kind },
				},
				{ deliverAs: "steer", triggerTurn: kind === "no-reply" || kind === "failed" },
			),
	});
	const ui = new AgentsUI(manager);

	registerSubagentTools(pi, manager);

	pi.registerMessageRenderer<MessageDetails>(SUBAGENT_MESSAGE, ({ content, details }, options, theme) => {
		if (!details) return;
		return messageLines(
			{
				marker: "message",
				name: "agent",
				status: "message",
				detail: details.name,
				body:
					options.expanded && typeof content === "string"
						? content.slice(childMessagePrefix(details.name).length)
						: undefined,
			},
			theme,
		);
	});

	pi.registerMessageRenderer<NoticeDetails>(SUBAGENT_NOTICE, ({ content, details }, options, theme) => {
		if (!details) return;
		const text = typeof content === "string" ? content : "";
		const prefix = noticePrefix(details.kind, details.name, text.includes("\n\n"));
		return messageLines(
			{
				...NOTICES[details.kind],
				name: "agent",
				detail: details.name,
				body: options.expanded && text.startsWith(prefix) ? text.slice(prefix.length) : undefined,
			},
			theme,
		);
	});

	pi.registerCommand(COMMAND, {
		description: "Open the subagent dashboard, list subagents, or stop one",
		handler: async (args, ctx) => {
			const value = args.trim();
			if (!value) return ui.open(ctx);
			if (value === "list") {
				return ctx.ui.notify(ui.listText(), "info");
			}
			if (value.startsWith("stop ")) {
				const ref = value.slice(5).trim();
				const record = manager.find(ref);
				if (!record) return ctx.ui.notify(`No subagent matched ${ref}. Available: ${manager.describe()}.`, "warning");
				const stopped = await manager.stop(record, "user");
				return ctx.ui.notify(stopped ? `Stopped ${record.name}.` : `${record.name} is not running.`, "info");
			}
			ctx.ui.notify(`Usage: /${COMMAND} [list|stop <name|id>]`, "warning");
		},
	});

	pi.registerShortcut(AGENTS_SHORTCUT, {
		description: "Open the subagent dashboard",
		handler: async (ctx) => ui.open(ctx),
	});

	pi.on("session_start", (_event, ctx) => {
		const latest = new Map<string, StoredAgent>();
		for (const entry of ctx.sessionManager.getBranch()) {
			if (entry.type !== "custom" || entry.customType !== STATE_KIND) continue;
			const stored = parseStoredRecord(entry.data);
			if (stored) latest.set(stored.id, stored);
		}
		publishedRunning = undefined;
		manager.restore([...latest.values()].map(restoreRecord));
	});

	pi.on("session_shutdown", (event) => manager.shutdown(event.reason));
}
