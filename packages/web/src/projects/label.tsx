/** What every project picker needs of a project. */
interface Named {
	key: string;
	name: string;
	archived_at?: string | null;
}

/** `name · key`, or the key alone when the name is the key. Plain text, never HTML. */
export function projectLabel(p: Named): string {
	return p.name === p.key ? p.key : `${p.name} · ${p.key}`;
}

/** Projects ordered by name (case-insensitive), then key. */
export function byProjectName<T extends Named>(projects: readonly T[]): T[] {
	return [...projects].sort(
		(a, b) =>
			a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) ||
			a.key.localeCompare(b.key),
	);
}

/** What a picker offers: active projects plus the archived ones in `keep` (its current values), by name. */
export function pickable<T extends Named>(
	projects: readonly T[] | undefined,
	keep: readonly string[] = [],
): T[] {
	return byProjectName(
		(projects ?? []).filter((p) => !p.archived_at || keep.includes(p.key)),
	);
}

/**
 * One `<option>` per `pickable` project, showing `projectLabel`; the value
 * is the key. `keep` is the picker's current value.
 */
export function ProjectOptions({
	projects,
	keep,
}: {
	projects: readonly Named[] | undefined;
	keep?: string | null;
}) {
	return pickable(projects, keep ? [keep] : []).map((p) => (
		<option key={p.key} value={p.key} title={projectLabel(p)}>
			{projectLabel(p)}
		</option>
	));
}
