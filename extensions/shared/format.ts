const UNITS: ReadonlyArray<readonly [string, number]> = [
	["w", 604_800],
	["d", 86_400],
	["h", 3_600],
	["m", 60],
	["s", 1],
];

export function formatDuration(ms: number): string {
	const seconds = Math.max(0, Math.floor(ms / 1000));
	const index = UNITS.findIndex(([, size]) => seconds >= size);
	if (index < 0 || index === UNITS.length - 1) return `${seconds}s`;
	const [unit, size] = UNITS[index];
	const next = UNITS[index + 1];
	return `${Math.floor(seconds / size)}${unit} ${Math.floor((seconds % size) / next[1])}${next[0]}`;
}

export function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
