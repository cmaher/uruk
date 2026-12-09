/** What every project picker needs of a project. */
interface Named {
	key: string;
	name: string;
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

/** One `<option>` per project, by name, showing `projectLabel`; the value is the key. */
export function ProjectOptions({
	projects,
}: {
	projects: readonly Named[] | undefined;
}) {
	return byProjectName(projects ?? []).map((p) => (
		<option key={p.key} value={p.key} title={projectLabel(p)}>
			{projectLabel(p)}
		</option>
	));
}
