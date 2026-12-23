import { execFile } from "node:child_process";
import type { BigIntStats } from "node:fs";
import { lstat, opendir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { generateDiffString } from "@earendil-works/pi-coding-agent";
import type { FileChange } from "./details.ts";

const MAX_TEXT_BYTES = 1024 * 1024;
const MAX_SNAPSHOT_FILES = 4096;
const MAX_SNAPSHOT_BYTES = 32 * 1024 * 1024;
const MAX_PATH_OUTPUT_BYTES = 2 * 1024 * 1024;
const MAX_CHANGED_FILES = 10;
const BATCH_SIZE = 16;
const execFileAsync = promisify(execFile);

type Content = { kind: "text"; text: string } | { kind: "absent" } | { kind: "other" };
type WorktreeFile = Content & { stat?: BigIntStats };

interface Baseline {
	head?: string;
	untracked: Set<string>;
	skipped: Set<string>;
	trackedOnly: boolean;
}

export interface GitSnapshot extends Baseline {
	root: string;
	files: Map<string, WorktreeFile>;
}

async function git(cwd: string, args: string[], input?: string): Promise<Buffer> {
	const result = execFileAsync("git", ["--no-optional-locks", "--literal-pathspecs", ...args], {
		cwd,
		encoding: "buffer",
		maxBuffer: input ? MAX_SNAPSHOT_BYTES + MAX_PATH_OUTPUT_BYTES : MAX_PATH_OUTPUT_BYTES,
	});
	if (input) {
		result.child.stdin?.on("error", () => {});
		result.child.stdin?.end(input);
	}
	return (await result).stdout;
}

function fromBytes(bytes: Buffer): Content {
	if (bytes.length > MAX_TEXT_BYTES || bytes.includes(0)) return { kind: "other" };
	return { kind: "text", text: bytes.toString("utf8") };
}

class SnapshotBudget {
	remaining = MAX_SNAPSHOT_BYTES;

	reserve(bytes: number): boolean {
		if (bytes > this.remaining) return false;
		this.remaining -= bytes;
		return true;
	}
}

async function readWorktree(
	path: string,
	budget: SnapshotBudget,
	previous?: WorktreeFile,
): Promise<WorktreeFile | undefined> {
	try {
		const stat = await lstat(path, { bigint: true });
		if (stat.isDirectory()) return { kind: "absent" };
		if (stat.isSymbolicLink() || stat.size > MAX_TEXT_BYTES) return { kind: "other" };
		if (!stat.isFile()) return undefined;
		const old = previous?.stat;
		if (
			old &&
			old.dev === stat.dev &&
			old.ino === stat.ino &&
			old.size === stat.size &&
			old.mtimeNs === stat.mtimeNs &&
			old.ctimeNs === stat.ctimeNs
		)
			return previous;
		if (!budget.reserve(Number(stat.size))) return { kind: "other" };
		const content = fromBytes(await readFile(path));
		// Files modified in the current timestamp tick may change again with identical metadata.
		if (previous || stat.ctimeNs / 1_000_000n >= BigInt(Date.now())) return content;
		return { ...content, stat };
	} catch (error) {
		const { code } = error as NodeJS.ErrnoException;
		if (code === "ENOENT" || code === "ENOTDIR") return { kind: "absent" };
		throw error;
	}
}

async function readHead(
	{ root, head }: GitSnapshot,
	paths: string[],
	budget: SnapshotBudget,
): Promise<Map<string, Content>> {
	const files = new Map<string, Content>();
	if (!head || !paths.length) return files;
	const tree = await git(root, ["ls-tree", "-lz", head, "--", ...paths]);
	const blobs: { path: string; object: string; size: number }[] = [];
	for (const entry of splitPaths(tree)) {
		const tab = entry.indexOf("\t");
		const [mode, type, object, size] = entry.slice(0, tab).split(/ +/);
		if (type !== "blob") continue;
		const path = entry.slice(tab + 1);
		if (mode === "120000" || Number(size) > MAX_TEXT_BYTES || !budget.reserve(Number(size)))
			files.set(path, { kind: "other" });
		else blobs.push({ path, object, size: Number(size) });
	}
	if (!blobs.length) return files;
	// Batch records contain a header, exactly size bytes of blob data and a final newline.
	const data = await git(root, ["cat-file", "--batch"], blobs.map(({ object }) => `${object}\n`).join(""));
	let offset = 0;
	for (const { path, object, size } of blobs) {
		const end = data.indexOf(10, offset);
		if (end < 0 || data.toString("ascii", offset, end) !== `${object} blob ${size}`)
			throw new Error(`Cannot read Git blob for ${path}`);
		files.set(path, fromBytes(data.subarray(end + 1, end + 1 + size)));
		offset = end + size + 2;
	}
	return files;
}

function splitPaths(output: Buffer): string[] {
	return output.toString("utf8").split("\0").filter(Boolean);
}

async function gitPaths(root: string, args: string[]): Promise<string[] | undefined> {
	try {
		return splitPaths(await git(root, args));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return undefined;
		throw error;
	}
}

async function status(
	root: string,
	trackedOnly = false,
	skipped = new Set<string>(),
): Promise<(Baseline & { tracked: string[] }) | undefined> {
	const entries = await gitPaths(root, [
		"status",
		"--porcelain=v2",
		"--branch",
		"--no-ahead-behind",
		"-z",
		trackedOnly ? "--untracked-files=no" : "--untracked-files=normal",
		"--no-renames",
	]);
	if (!entries) return trackedOnly ? undefined : status(root, true);
	let head: string | undefined;
	const tracked: string[] = [];
	const untracked = new Set<string>();
	const directories: string[] = [];
	const headPrefix = "# branch.oid ";
	for (const entry of entries) {
		if (entry.startsWith(headPrefix)) {
			const oid = entry.slice(headPrefix.length);
			if (oid !== "(initial)") head = oid;
		} else if (entry.startsWith("? ") && entry.endsWith("/")) directories.push(entry.slice(2));
		else if (entry.startsWith("? ")) untracked.add(entry.slice(2));
		else if (entry.startsWith("1 ")) {
			const path = entry.replace(/^1 (?:\S+ ){7}/, "");
			tracked.push(path);
			// Git's normal untracked mode omits children when a directory replaces a tracked file.
			if (!trackedOnly && entry[3] === "D" && entry[5] === "N") directories.push(`${path}/`);
		} else if (entry.startsWith("u ")) tracked.push(entry.replace(/^u (?:\S+ ){9}/, ""));
		if (tracked.length > MAX_SNAPSHOT_FILES) return undefined;
		if (untracked.size + directories.length > MAX_SNAPSHOT_FILES) return status(root, true);
	}
	let remaining = MAX_SNAPSHOT_FILES - untracked.size;
	const small: string[] = [];
	for (const dir of directories) {
		if (skipped.has(dir)) continue;
		const pending = [join(root, dir)];
		for (const folder of pending) {
			if (remaining <= 0) break;
			const handle = await opendir(folder, { bufferSize: 256 }).catch((error: NodeJS.ErrnoException) => {
				if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
			});
			if (!handle) continue;
			for await (const entry of handle) {
				if (--remaining <= 0) break;
				if (entry.isDirectory()) pending.push(join(folder, entry.name));
			}
		}
		if (remaining <= 0) skipped.add(dir);
		else small.push(dir);
	}
	for (let i = 0; i < small.length; i += BATCH_SIZE) {
		const dirs = small.slice(i, i + BATCH_SIZE);
		const files = await gitPaths(root, ["ls-files", "--others", "--exclude-standard", "-z", "--", ...dirs]);
		if (!files || files.length + untracked.size > MAX_SNAPSHOT_FILES) return status(root, true);
		for (const file of files) untracked.add(file);
	}
	return { head, tracked, untracked, trackedOnly, skipped };
}

async function committedPaths({ root, head: before }: GitSnapshot, after?: string): Promise<string[] | undefined> {
	if (before === after) return [];
	if (before && after) {
		return gitPaths(root, ["diff", "--name-only", "--no-renames", "-z", before, after, "--"]);
	}
	const tree = after ?? before;
	return tree ? gitPaths(root, ["ls-tree", "-r", "--name-only", "-z", tree]) : [];
}

export async function captureSnapshot(cwd: string): Promise<GitSnapshot | undefined> {
	const root = await git(cwd, ["rev-parse", "--show-toplevel"]).then(
		(stdout) => stdout.toString("utf8").trimEnd(),
		() => undefined,
	);
	if (!root) return undefined;
	const state = await status(root);
	if (!state) return undefined;
	const { tracked, ...baseline } = state;
	const budget = new SnapshotBudget();
	const files = new Map<string, WorktreeFile>();
	for (let i = 0; i < tracked.length; i += BATCH_SIZE) {
		await Promise.all(
			tracked.slice(i, i + BATCH_SIZE).map(async (path) => {
				const content = await readWorktree(join(root, path), budget);
				if (content) files.set(path, content);
			}),
		);
	}
	return { root, files, ...baseline };
}

export async function changedFiles(snapshot: GitSnapshot, excluded: ReadonlySet<string>): Promise<FileChange[]> {
	const state = await status(snapshot.root, snapshot.trackedOnly, new Set(snapshot.skipped));
	if (!state) return [];
	const committed = await committedPaths(snapshot, state.head);
	if (!committed || committed.length > MAX_SNAPSHOT_FILES) return [];
	const tracked = new Set([...state.tracked, ...committed, ...snapshot.files.keys()]);
	const candidates = new Set([...tracked, ...state.untracked]);
	const skipped = [...snapshot.skipped];
	const paths = [...candidates]
		.filter((path) => !snapshot.untracked.has(path) && !skipped.some((dir) => path.startsWith(dir)))
		.slice(0, MAX_SNAPSHOT_FILES);
	const budget = new SnapshotBudget();
	const changes: { path: string; oldText: string; newText: string; size: number }[] = [];
	for (let i = 0; i < paths.length; i += BATCH_SIZE) {
		const batch = await Promise.all(
			paths.slice(i, i + BATCH_SIZE).map(async (path) => {
				const absolute = join(snapshot.root, path);
				const before = snapshot.files.get(path);
				if (excluded.has(absolute) || before?.kind === "other") return;
				const after = await readWorktree(absolute, budget, before);
				if (!after || after.kind === "other" || after === before) return;
				return { path, absolute, before, after };
			}),
		);
		const files = batch.filter((file) => file !== undefined);
		const originals = await readHead(
			snapshot,
			files.filter((file) => !file.before && tracked.has(file.path)).map((file) => file.path),
			budget,
		);
		for (const file of files) {
			const before = file.before ?? originals.get(file.path);
			if (before?.kind === "other" || (!before && snapshot.trackedOnly)) continue;
			const oldText = before?.kind === "text" ? before.text : "";
			const newText = file.after.kind === "text" ? file.after.text : "";
			if (oldText === newText) continue;
			changes.push({
				path: file.absolute,
				oldText,
				newText,
				size: Buffer.byteLength(oldText) + Buffer.byteLength(newText),
			});
		}
	}
	return changes
		.sort((a, b) => a.size - b.size || a.path.localeCompare(b.path))
		.slice(0, MAX_CHANGED_FILES)
		.map(({ path, oldText, newText }) => ({ path, diff: generateDiffString(oldText, newText).diff }));
}
