const WINDOW_MS = 30_000;
const MIN_REPETITIONS = 2;

const LOOP_BLOCK_GUIDANCE = "Do not poll. Change the input or the approach, or end the turn.";

export function loopBlockReason(distinct: number): string {
	const window = `${WINDOW_MS / 1000}s`;
	if (distinct === 1) {
		return `Blocked: identical tool call repeated within the last ${window}. Repeating it cannot produce a new result. ${LOOP_BLOCK_GUIDANCE}`;
	}
	return `Blocked: the same ${distinct} tool calls repeated within the last ${window}. Repeating them cannot produce a new result. ${LOOP_BLOCK_GUIDANCE}`;
}

export function callKey(toolName: string, input: unknown): string {
	return JSON.stringify([toolName, input]);
}

interface Step {
	call: string;
	at: number;
}

export class LoopGuard {
	private steps: Step[] = [];

	cycleSize(next: string, now = Date.now()): number | undefined {
		let expired = 0;
		while (expired < this.steps.length && now - this.steps[expired].at > WINDOW_MS) expired++;
		if (expired) this.steps.splice(0, expired);
		const end = this.steps.length;
		for (let size = 1; size * MIN_REPETITIONS <= end; size++) {
			const start = end - size * MIN_REPETITIONS;
			if (this.steps[start].call !== next) continue;
			let i = start + size;
			while (i < end && this.steps[i].call === this.steps[i - size].call) i++;
			if (i === end) return size;
		}
		return undefined;
	}

	record(call: string, now = Date.now()): void {
		this.steps.push({ call, at: now });
	}

	reset(): void {
		this.steps = [];
	}
}
