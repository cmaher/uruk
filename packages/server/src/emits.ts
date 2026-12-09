import type { ChangeEvent, ChangeKind } from "@uruk/contract";
import type { Managers } from "@uruk/core";

/** One event for `ids` (deduplicated); none when there are no IDs. */
export function event(kind: ChangeKind, ids: readonly string[]): ChangeEvent[] {
	return ids.length === 0 ? [] : [{ kind, ids: [...new Set(ids)] }];
}

export const RESET: ChangeEvent[] = [{ kind: "reset", ids: [] }];

/** The tickets' IDs plus every ancestor's (their rollups change too). */
export function lineages(m: Managers, refs: readonly string[]): string[] {
	return refs.flatMap((ref) => m.tickets.lineage(ref));
}

/** A ticket event for `refs` and their ancestors. */
export function ticketEvent(
	m: Managers,
	...refs: readonly string[]
): ChangeEvent[] {
	return event("ticket", lineages(m, refs));
}

/** Keys of the projects whose brain is one of `names`. */
export function projectsUsingBrain(
	m: Managers,
	...names: readonly string[]
): string[] {
	return m.projects
		.list()
		.filter((p) => p.brain !== null && names.includes(p.brain))
		.map((p) => p.key);
}
