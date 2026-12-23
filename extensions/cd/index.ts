import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { type ExtensionAPI, SessionManager } from "@earendil-works/pi-coding-agent";
import { expandPath } from "../shared/path.ts";

export default function cdExtension(pi: ExtensionAPI): void {
	pi.registerCommand("cd", {
		description: "Move the current session to another working directory",
		handler: async (args, ctx) => {
			const input = args.trim();
			if (!input) {
				ctx.ui.notify(ctx.cwd, "info");
				return;
			}
			const target = resolve(ctx.cwd, expandPath(input));
			if (!existsSync(target) || !statSync(target).isDirectory()) {
				ctx.ui.notify(`Not a directory: ${target}`, "error");
				return;
			}
			if (target === ctx.cwd) return;

			await ctx.waitForIdle();
			const session = ctx.sessionManager;
			const oldFile = session.getSessionFile();
			const header = session.getHeader();
			if (!oldFile || !header) {
				ctx.ui.notify("/cd requires a persisted session", "error");
				return;
			}

			const oldCwd = ctx.cwd;
			// ReadonlySessionManager leaves out getCustomSessionDir(), which the live session manager provides.
			// Creating a manager only derives the default directory; nothing is written until a session file is saved.
			const sessionDir =
				(session as SessionManager).getCustomSessionDir() ?? SessionManager.create(target).getSessionDir();
			const fileTimestamp = new Date().toISOString().replace(/[:.]/g, "-");
			const newFile = join(sessionDir, `${fileTimestamp}_${header.id}_${randomUUID()}.jsonl`);
			const leafId = session.getLeafId();
			const entries = session.getEntries();
			const content = [{ ...header, cwd: target }, ...entries].map((entry) => `${JSON.stringify(entry)}\n`).join("");
			mkdirSync(sessionDir, { recursive: true });
			writeFileSync(newFile, content, { flag: "wx" });

			let switched = false;
			try {
				if (leafId !== (entries.at(-1)?.id ?? null)) {
					const copied = SessionManager.open(newFile);
					if (leafId === null) copied.resetLeaf();
					else copied.branch(leafId);
					copied.appendCustomEntry("cd-branch");
				}
				await ctx.switchSession(newFile, {
					withSession: async (next) => {
						switched = true;
						// Pi opens the destination before the outgoing session's shutdown handlers append their entries.
						const tail = session.getEntries().slice(entries.length);
						if (tail.length) {
							const manager = next.sessionManager as SessionManager;
							tail[0] = { ...tail[0], parentId: manager.getLeafId() };
							appendFileSync(newFile, tail.map((entry) => `${JSON.stringify(entry)}\n`).join(""));
							manager.setSessionFile(newFile);
						}
						await next.sendMessage({
							customType: "cd",
							content: `Working directory changed from ${oldCwd} to ${next.cwd}`,
							display: true,
						});
						rmSync(oldFile, { force: true });
					},
				});
			} finally {
				if (!switched) rmSync(newFile, { force: true });
			}
		},
	});
}
