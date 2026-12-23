/** ID letters: `F` for features, `R` for roadmaps, `I` for ideas. */
export type PlanPrefix = "F" | "R" | "I";

/** A parsed feature, roadmap or idea ID; `project` is null for a general item. */
export interface PlanRef {
	project: string | null;
	seq: number;
}

/** `mcraft-F1`, or `F-93` for a general item. */
export function formatPlanRef(prefix: PlanPrefix, ref: PlanRef): string {
	return ref.project === null
		? `${prefix}-${ref.seq}`
		: `${ref.project}-${prefix}${ref.seq}`;
}

/** Parses either ID form, ignoring case and leading zeros; null when `text` is neither. */
export function parsePlanRef(prefix: PlanPrefix, text: string): PlanRef | null {
	const match = new RegExp(
		`^(?:([a-z](?:[a-z0-9-]*[a-z0-9])?)-${prefix}|${prefix}-)(\\d+)$`,
		"i",
	).exec(text);
	const seq = Number(match?.[2]);
	if (!match || !Number.isSafeInteger(seq)) return null;
	return { project: match[1]?.toLowerCase() ?? null, seq };
}
