export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function record(value: unknown): Record<string, unknown> | undefined {
	return isRecord(value) ? value : undefined;
}

export function text(value: unknown): string {
	return typeof value === "string" ? value : "";
}

export function stringIds(value: unknown, key: string): string[] | undefined {
	const data = record(value);
	if (!data) return undefined;
	const ids = data[key];
	if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string" || !id)) return undefined;
	return [...new Set(ids)];
}
