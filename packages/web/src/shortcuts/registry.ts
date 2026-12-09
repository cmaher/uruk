/** What a shortcut can do; the Layout provides it. */
export interface ShortcutActions {
	navigate: (to: string) => void;
	openCreate: () => void;
	focusQuery: () => void;
	selectTab: (n: number) => void;
	toggleHelp: () => void;
}

export interface Shortcut {
	/** As shown in the help overlay. */
	keys: string;
	description: string;
	/** Key sequence (`e.key` values), or "digit" for 1–9. */
	sequence: readonly string[] | "digit";
	run: (actions: ShortcutActions, key: string) => void;
}

/** The one list both the key handler and the `?` overlay read. */
export const SHORTCUTS: readonly Shortcut[] = [
	{
		keys: "1 – 9",
		description: "Open view tab 1–9",
		sequence: "digit",
		run: (a, key) => a.selectTab(Number(key)),
	},
	{
		keys: "/",
		description: "Focus the query bar",
		sequence: ["/"],
		run: (a) => a.focusQuery(),
	},
	{
		keys: "c",
		description: "Create a ticket",
		sequence: ["c"],
		run: (a) => a.openCreate(),
	},
	{
		keys: "g r",
		description: "Go to roadmaps",
		sequence: ["g", "r"],
		run: (a) => a.navigate("/roadmaps"),
	},
	{
		keys: "g p",
		description: "Go to projects",
		sequence: ["g", "p"],
		run: (a) => a.navigate("/projects"),
	},
	{
		keys: "?",
		description: "Show keyboard shortcuts",
		sequence: ["?"],
		run: (a) => a.toggleHelp(),
	},
];

/** The shortcut for `keys` typed in order, if any. */
export function findShortcut(keys: readonly string[]): Shortcut | undefined {
	return SHORTCUTS.find((s) =>
		s.sequence === "digit"
			? keys.length === 1 && /^[1-9]$/.test(keys[0] ?? "")
			: s.sequence.length === keys.length &&
				s.sequence.every((k, i) => k === keys[i]),
	);
}

/** Whether `keys` starts a longer sequence (e.g. `g`). */
export function isPrefix(keys: readonly string[]): boolean {
	return SHORTCUTS.some(
		(s) =>
			s.sequence !== "digit" &&
			s.sequence.length > keys.length &&
			keys.every((k, i) => s.sequence[i] === k),
	);
}
