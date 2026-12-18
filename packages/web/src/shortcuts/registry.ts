/** What a shortcut can do; the Layout provides it. */
export interface ShortcutActions {
	navigate: (to: string) => void;
	openCreate: () => void;
	focusQuery: () => void;
	selectTab: (n: number) => void;
	moveRow: (delta: number) => void;
	openRow: () => void;
	toggleHelp: () => void;
}

interface ShortcutBase {
	/** As shown in the help overlay. */
	keys: string;
	description: string;
}

/** Handled by the global key handler. */
export interface GlobalShortcut extends ShortcutBase {
	scope: "global";
	/** Key sequence (`e.key` values), or "digit" for 1–9. */
	sequence: readonly string[] | "digit";
	run: (actions: ShortcutActions, key: string) => void;
}

/** Handled by the dialogs themselves; listed here so the overlay shows them. */
export interface DialogShortcut extends ShortcutBase {
	scope: "dialog";
}

export type Shortcut = GlobalShortcut | DialogShortcut;

/** The one list both the key handler and the `?` overlay read. */
export const SHORTCUTS: readonly Shortcut[] = [
	{
		keys: "1 – 9",
		description: "Open view tab 1–9",
		scope: "global",
		sequence: "digit",
		run: (a, key) => a.selectTab(Number(key)),
	},
	{
		keys: "j",
		description: "Next row in the ticket table",
		scope: "global",
		sequence: ["j"],
		run: (a) => a.moveRow(1),
	},
	{
		keys: "k",
		description: "Previous row in the ticket table",
		scope: "global",
		sequence: ["k"],
		run: (a) => a.moveRow(-1),
	},
	{
		keys: "Enter",
		description: "Open the highlighted row",
		scope: "global",
		sequence: ["Enter"],
		run: (a) => a.openRow(),
	},
	{
		keys: "/",
		description: "Focus the query bar",
		scope: "global",
		sequence: ["/"],
		run: (a) => a.focusQuery(),
	},
	{
		keys: "c",
		description: "Create a ticket",
		scope: "global",
		sequence: ["c"],
		run: (a) => a.openCreate(),
	},
	{
		keys: "g r",
		description: "Go to roadmaps",
		scope: "global",
		sequence: ["g", "r"],
		run: (a) => a.navigate("/roadmaps"),
	},
	{
		keys: "g p",
		description: "Go to projects",
		scope: "global",
		sequence: ["g", "p"],
		run: (a) => a.navigate("/projects"),
	},
	{
		keys: "?",
		description: "Show keyboard shortcuts",
		scope: "global",
		sequence: ["?"],
		run: (a) => a.toggleHelp(),
	},
	{
		scope: "dialog",
		keys: "⌘/Ctrl ⏎",
		description: "Create, in the create dialog",
	},
	{
		scope: "dialog",
		keys: "Esc",
		description: "Close a picker, then the dialog",
	},
];

const GLOBAL = SHORTCUTS.filter(
	(s): s is GlobalShortcut => s.scope === "global",
);

/** The shortcut for `keys` typed in order, if any. */
export function findShortcut(
	keys: readonly string[],
): GlobalShortcut | undefined {
	return GLOBAL.find((s) =>
		s.sequence === "digit"
			? keys.length === 1 && /^[1-9]$/.test(keys[0] ?? "")
			: s.sequence.length === keys.length &&
				s.sequence.every((k, i) => k === keys[i]),
	);
}

/** Whether `keys` starts a longer sequence (e.g. `g`). */
export function isPrefix(keys: readonly string[]): boolean {
	return GLOBAL.some(
		(s) =>
			s.sequence !== "digit" &&
			s.sequence.length > keys.length &&
			keys.every((k, i) => s.sequence[i] === k),
	);
}
