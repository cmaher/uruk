import {
	parseQuery,
	type SortField,
	termsOf,
	VIEW_COLUMNS,
} from "@uruk/contract";
import { createContext, useContext, useSyncExternalStore } from "react";
import { appendTerm, canonical, resolveKey } from "../query/edit.js";

export type ViewColumn = (typeof VIEW_COLUMNS)[number];

/** Shown when a view saves no columns (`[]`). */
export const DEFAULT_COLUMNS: readonly ViewColumn[] = [
	"id",
	"title",
	"status",
	"type",
	"priority",
	"updated",
];

/** What a tab edits before Save: its query and columns. */
export interface Working {
	query: string;
	columns: readonly ViewColumn[];
}

interface SavedView {
	query: string;
	columns: readonly ViewColumn[];
}

/** The saved view as a working state (empty columns → the defaults). */
export function savedWorking(view: SavedView): Working {
	return {
		query: view.query,
		columns: view.columns.length > 0 ? view.columns : DEFAULT_COLUMNS,
	};
}

/** Canonical text when the query parses, so `status:open` ≡ `status: open`-style respellings are not edits. */
function comparable(query: string): string {
	const c = canonical(query);
	return c.ok ? c.value : query;
}

/** Whether the tab differs from its saved view (query, sort or columns). */
export function isModified(view: SavedView, working: Working): boolean {
	const saved = savedWorking(view);
	return (
		comparable(saved.query) !== comparable(working.query) ||
		saved.columns.length !== working.columns.length ||
		saved.columns.some((c, i) => c !== working.columns[i])
	);
}

/** `columns` with `column` toggled, kept in VIEW_COLUMNS order. */
export function toggleColumn(
	columns: readonly ViewColumn[],
	column: ViewColumn,
): ViewColumn[] {
	const next = new Set(columns);
	if (next.has(column)) next.delete(column);
	else next.add(column);
	return VIEW_COLUMNS.filter((c) => next.has(c));
}

function termsFor(query: string, key: string) {
	return termsOf(query).filter(
		(t) => t.key !== null && resolveKey(t.key) === key,
	);
}

/** The single project a query narrows to (`project:ur`), else null ("All"). */
export function projectOf(query: string): string | null {
	const terms = termsFor(query, "project");
	const only = terms[0];
	if (terms.length !== 1 || !only || only.negated) return null;
	return only.values.length === 1 ? (only.values[0]?.text ?? null) : null;
}

/** Replaces every `key:` term with `term` (none for ""), appending when there was none. */
function rewriteKey(query: string, key: string, term: string): string {
	const terms = termsFor(query, key);
	if (terms.length === 0) return term ? appendTerm(query, term) : query;
	// Splice from the end so earlier spans stay valid, then tidy spaces once.
	let text = query;
	for (const t of [...terms].reverse()) {
		const replacement = t === terms[0] ? term : "";
		text = `${text.slice(0, t.start)}${replacement}${text.slice(t.end)}`;
	}
	return text.replace(/\s+/g, " ").trim();
}

/** The header project switcher: `project:<key>`, or no project term for "All". */
export function withProject(query: string, project: string | null): string {
	return rewriteKey(query, "project", project ? `project:${project}` : "");
}

/** The query's sort (null = the default, priority ascending). */
export function sortOf(
	query: string,
): { field: SortField; desc: boolean } | null {
	const parsed = parseQuery(query);
	return parsed.ok ? parsed.query.sort : null;
}

/** Header click: ascending, then descending, then back to the default. */
export function nextSort(query: string, field: SortField): string {
	const current = sortOf(query);
	let term = `sort:${field}`;
	if (current?.field === field) term = current.desc ? "" : `sort:-${field}`;
	return rewriteKey(query, "sort", term);
}

/**
 * Per-tab working state, kept while you move between tabs and pages;
 * a tab with no entry shows its saved view.
 */
export class WorkingStore {
	private states: ReadonlyMap<string, Working> = new Map();
	private readonly listeners = new Set<() => void>();

	readonly subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	};

	readonly snapshot = (): ReadonlyMap<string, Working> => this.states;

	set(viewId: string, working: Working): void {
		this.update((m) => m.set(viewId, working));
	}

	/** Revert: back to the saved view. */
	clear(viewId: string): void {
		this.update((m) => m.delete(viewId));
	}

	private update(change: (m: Map<string, Working>) => void): void {
		const next = new Map(this.states);
		change(next);
		this.states = next;
		for (const listener of this.listeners) listener();
	}
}

/** Records a tab's edit; matching the saved view again clears the modified state. */
export function setWorking(
	store: WorkingStore,
	view: SavedView & { id: string },
	working: Working,
): void {
	if (isModified(view, working)) store.set(view.id, working);
	else store.clear(view.id);
}

export const WorkingContext = createContext<WorkingStore | null>(null);

export function useWorkingStore(): WorkingStore {
	const store = useContext(WorkingContext);
	if (!store) throw new Error("useWorkingStore outside WorkingContext");
	return store;
}

/** Every tab's unsaved working state, re-rendering on change. */
export function useWorkingStates(): ReadonlyMap<string, Working> {
	const store = useWorkingStore();
	return useSyncExternalStore(store.subscribe, store.snapshot);
}
