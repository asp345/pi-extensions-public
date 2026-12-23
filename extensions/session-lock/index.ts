import { AsyncLocalStorage } from "node:async_hooks";
import { spawnSync } from "node:child_process";
import {
	closeSync,
	constants,
	existsSync,
	fstatSync,
	ftruncateSync,
	mkdirSync,
	openSync,
	readSync,
	realpathSync,
	writeSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { AgentSession, AgentSessionRuntime, type ExtensionAPI, SessionManager } from "@earendil-works/pi-coding-agent";
import { errorMessage } from "../shared/format.ts";
import { expandPath } from "../shared/path.ts";

interface Lock {
	path: string;
	fd: number;
}

interface Switch {
	reservation?: Lock;
}

interface Owner {
	manager: SessionManager;
	lock: Lock;
}

interface LockState {
	token: symbol;
	switching: AsyncLocalStorage<Switch>;
	owners: Map<string, Owner>;
	cleanup: () => void;
}

const SWITCH = Symbol.for("session-lock:switch");
const TOKEN = Symbol();

function canonicalPath(file: string): string {
	file = expandPath(file);
	if (existsSync(file)) return realpathSync(file);
	const dir = dirname(resolve(file));
	mkdirSync(dir, { recursive: true });
	return join(realpathSync(dir), basename(file));
}

function acquire(path: string): Lock {
	// Pi creates the JSONL file exclusively on the first message. Keep a stable lock inode across opens.
	const dir = join(dirname(path), ".locks");
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const fd = openSync(
		join(dir, `${basename(path)}.lock`),
		constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW,
		0o600,
	);
	try {
		const info = fstatSync(fd);
		if (!info.isFile() || info.nlink !== 1) throw new Error(`Invalid session lock for ${path}`);
		// fd 3 shares Pi's open file description. The lock survives the flock process exiting.
		const result = spawnSync("flock", ["-n", "-E", "75", "3"], {
			stdio: ["ignore", "ignore", "pipe", fd],
			encoding: "utf8",
		});
		if (result.error) throw result.error;
		if (result.status === 75) {
			const buffer = Buffer.alloc(16);
			const pid = buffer.toString("utf8", 0, readSync(fd, buffer, 0, buffer.length, 0)).trim();
			const owner = /^\d+$/.test(pid) ? ` (PID ${pid})` : "";
			throw new Error(`Session already open${owner}: ${path}`);
		}
		if (result.status !== 0) throw new Error(`Cannot lock ${path}: ${result.stderr.trim() || result.signal}`);
		ftruncateSync(fd);
		writeSync(fd, `${process.pid}\n`);
		return { path, fd };
	} catch (error) {
		closeSync(fd);
		throw error;
	}
}

function install(): AsyncLocalStorage<Switch> {
	const host = AgentSessionRuntime.prototype;
	const previous = Reflect.get(host, SWITCH) as LockState | undefined;
	if (previous?.token === TOKEN) return previous.switching;
	previous?.cleanup();
	// Pi can reload this extension mid-switch when the destination has a different cwd.
	const switching = previous?.switching ?? new AsyncLocalStorage<Switch>();
	const owners = previous?.owners ?? new Map<string, Owner>();

	async function transition<T>(run: () => Promise<T>): Promise<T> {
		const state: Switch = {};
		try {
			return await switching.run(state, run);
		} finally {
			if (state.reservation) closeSync(state.reservation.fd);
		}
	}
	const { switchSession, importFromJsonl } = host;
	host.switchSession = function (...args) {
		return transition(() => switchSession.apply(this, args));
	};
	host.importFromJsonl = function (...args) {
		return transition(() => importFromJsonl.apply(this, args));
	};

	// Pi's session selector opens a separate manager to rename the active session.
	const appendSessionInfo = SessionManager.prototype.appendSessionInfo;
	SessionManager.prototype.appendSessionInfo = function (name) {
		const file = this.getSessionFile();
		const owner = file && owners.size > 0 && existsSync(file) ? owners.get(canonicalPath(file))?.manager : undefined;
		return appendSessionInfo.call(owner ?? this, name);
	};

	// The SDK can append missing model metadata before constructing AgentSession.
	const persist = SessionManager.prototype._persist;
	SessionManager.prototype._persist = function (entry) {
		const file = this.getSessionFile();
		if (!file || !existsSync(file)) return persist.call(this, entry);
		const path = canonicalPath(file);
		if (owners.get(path)?.manager === this) return persist.call(this, entry);
		if (switching.getStore()?.reservation?.path === path) return persist.call(this, entry);
		const lock = acquire(path);
		try {
			return persist.call(this, entry);
		} finally {
			closeSync(lock.fd);
		}
	};

	const prototype = AgentSession.prototype;
	type BuildRuntime = (this: AgentSession, options: unknown) => void;
	const build = Reflect.get(prototype, "_buildRuntime") as BuildRuntime;
	Reflect.set(prototype, "_buildRuntime", function (this: AgentSession, options: unknown) {
		const file = this.sessionFile;
		if (!file) return build.call(this, options);
		const path = canonicalPath(file);
		if (owners.get(path)?.manager === this.sessionManager) return build.call(this, options);
		const state = switching.getStore();
		const lock = state?.reservation?.path === path ? state.reservation : acquire(path);
		if (state?.reservation === lock) state.reservation = undefined;
		owners.set(path, { manager: this.sessionManager, lock });
		try {
			build.call(this, options);
		} catch (error) {
			release(this.sessionManager);
			throw error;
		}
	});

	function release(manager: SessionManager): void {
		for (const [path, owner] of owners) {
			if (owner.manager !== manager) continue;
			owners.delete(path);
			closeSync(owner.lock.fd);
		}
	}
	const dispose = prototype.dispose;
	prototype.dispose = function () {
		try {
			dispose.call(this);
		} finally {
			release(this.sessionManager);
		}
	};
	Reflect.set(host, SWITCH, {
		token: TOKEN,
		switching,
		owners,
		cleanup: () => {
			host.switchSession = switchSession;
			host.importFromJsonl = importFromJsonl;
			SessionManager.prototype.appendSessionInfo = appendSessionInfo;
			SessionManager.prototype._persist = persist;
			Reflect.set(prototype, "_buildRuntime", build);
			prototype.dispose = dispose;
		},
	} satisfies LockState);
	return switching;
}

export default function sessionLock(pi: ExtensionAPI): void {
	const switching = install();
	pi.on("session_before_switch", (event, ctx) => {
		const state = switching.getStore();
		if (!state || !event.targetSessionFile) return;
		try {
			state.reservation = acquire(canonicalPath(event.targetSessionFile));
		} catch (error) {
			ctx.ui.notify(errorMessage(error), "warning");
			return { cancel: true };
		}
	});
}
