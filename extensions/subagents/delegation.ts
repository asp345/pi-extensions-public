const PREVIEW_CHARS = 500;

export function delegationPrompt(task: string, context: string, cwd: string): string {
	return [
		"[task from parent]",
		"",
		`Working directory: ${cwd}`,
		"The parent conversation is not inherited. Work only from this explicit handoff and evidence you inspect yourself.",
		"The parent does not see your text output. Deliver your answer with send_message.",
		"",
		"## Task",
		task.trim(),
		"",
		"## Context from parent",
		context.trim(),
	].join("\n");
}

export function parentMessagePrompt(message: string): string {
	return `[message from parent]\n\n${message.trim()}\n\nIf this calls for an answer, deliver it with send_message.`;
}

export function childMessagePrefix(name: string): string {
	return `[message from child:${name}]\n\n`;
}

export type NoticeKind = "no-reply" | "failed" | "cancelled" | "interrupted";

export function noticePrefix(kind: NoticeKind, name: string, hasBody = true): string {
	const header = kind === "failed" ? `[child-failed child:${name}]` : `[child-exited: ${kind} child:${name}]`;
	if (!hasBody) return header;
	return kind === "no-reply" ? `${header}\n\nLast assistant text: ` : `${header}\n\n`;
}

export function preview(text: string | undefined): string | undefined {
	const value = text?.replace(/\s+/gu, " ").trim();
	if (!value) return undefined;
	return value.length > PREVIEW_CHARS ? `${value.slice(0, PREVIEW_CHARS - 1)}…` : value;
}
