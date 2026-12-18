import { type QueryError, type QueryTerm, termsOf } from "@uruk/contract";
import { useEffect, useState } from "react";
import { useApiQuery } from "../api/queries.js";
import { isComposing } from "../components/keys.js";
import { pickable, projectLabel } from "../projects/label.js";
import { appendTerm, canonical, errorsIn, replaceTerm } from "./edit.js";
import { type Suggestion, suggest } from "./suggest.js";
import { TermEditor } from "./TermEditor.js";

/** `/` focuses the element carrying this attribute. */
export const QUERY_INPUT_ATTR = "data-query-input";

/**
 * Ticket query editor: one chip per term (click to edit with a picker, × to
 * remove), a draft input with key/value autocomplete, and parse errors
 * underlined at their span. Parsing and printing are the contract's; only a
 * query that parses is emitted, in canonical form, through `onChange`.
 */
export function QueryBar({
	value,
	onChange,
}: {
	value: string;
	onChange: (canonicalQuery: string) => void;
}) {
	const [text, setText] = useState(value);
	const [draft, setDraft] = useState("");
	const [editing, setEditing] = useState<number | null>(null);
	const [highlight, setHighlight] = useState(-1);
	const projects = useApiQuery("listProjects");
	const features = useApiQuery("listFeatures", {});

	// Adopt an outside change unless it is just our own text, canonicalised.
	useEffect(() => {
		setText((current) => {
			const mine = canonical(current);
			return mine.ok && mine.value === value ? current : value;
		});
	}, [value]);

	const update = (next: string) => {
		setText(next);
		setEditing(null);
		const result = canonical(next);
		if (result.ok && result.value !== value) onChange(result.value);
	};

	const terms = termsOf(text);
	const editingTerm = editing === null ? undefined : terms[editing];
	const result = canonical(text);
	const errors = result.ok ? [] : result.errors;
	const projectList = pickable(projects.data);
	const suggestions = suggest(draft, {
		project: projectList.map((p) => p.key),
		feature: features.data?.map((f) => f.id),
		projectLabels: Object.fromEntries(
			projectList.map((p) => [p.key, projectLabel(p)]),
		),
	});

	const accept = (s: Suggestion) => {
		setDraft(s.insert);
		setHighlight(-1);
	};
	const commit = () => {
		if (!draft.trim()) return;
		update(appendTerm(text, draft));
		setDraft("");
		setHighlight(-1);
	};
	const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
		// Keys that confirm or cancel an IME composition are not ours.
		if (isComposing(e.nativeEvent)) return;
		const chosen = suggestions[highlight];
		if (e.key === "ArrowDown" || e.key === "ArrowUp") {
			e.preventDefault();
			const step = e.key === "ArrowDown" ? 1 : -1;
			setHighlight((h) =>
				Math.max(-1, Math.min(suggestions.length - 1, h + step)),
			);
		} else if (e.key === "Tab" && suggestions.length > 0) {
			e.preventDefault();
			accept(chosen ?? (suggestions[0] as Suggestion));
		} else if (e.key === "Enter") {
			e.preventDefault();
			if (chosen) accept(chosen);
			else commit();
		} else if (e.key === "Escape") {
			setDraft("");
			setHighlight(-1);
		} else if (e.key === "Backspace" && draft === "" && terms.length > 0) {
			update(replaceTerm(text, terms[terms.length - 1] as QueryTerm, ""));
		}
	};

	return (
		<div className="w-full">
			<div className="input input-sm flex h-auto min-h-8 w-full flex-wrap items-center gap-1 py-1">
				{terms.map((term, i) => (
					<Chip
						key={`${term.start}:${term.raw}`}
						term={term}
						errors={errorsIn(errors, term.start, term.end)}
						onEdit={() => setEditing(editing === i ? null : i)}
						onApply={(replacement) =>
							update(replaceTerm(text, term, replacement))
						}
					/>
				))}
				<div className="relative min-w-32 flex-1">
					<input
						className="w-full bg-transparent font-mono outline-none"
						aria-label="query"
						placeholder={terms.length ? "" : "status:open prio:<2 text…"}
						{...{ [QUERY_INPUT_ATTR]: "" }}
						value={draft}
						onChange={(e) => {
							setDraft(e.target.value);
							setHighlight(-1);
						}}
						onKeyDown={onKeyDown}
					/>
					{suggestions.length > 0 && (
						<ul
							aria-label="suggestions"
							className="menu menu-xs absolute z-20 w-48 rounded-box bg-base-100 shadow"
						>
							{suggestions.map((s, i) => (
								<li key={s.insert}>
									<button
										type="button"
										className={`truncate font-mono ${i === highlight ? "menu-active" : ""}`}
										title={s.label}
										aria-current={i === highlight}
										onMouseDown={(e) => e.preventDefault()}
										onClick={() => accept(s)}
									>
										{s.label}
									</button>
								</li>
							))}
						</ul>
					)}
				</div>
			</div>
			{editingTerm && (
				// Outside `.input`: its `input` rule would restyle the picker's controls.
				<div className="relative">
					<TermEditor
						key={`${editingTerm.start}:${editingTerm.raw}`}
						term={editingTerm}
						onApply={(replacement) =>
							update(replaceTerm(text, editingTerm, replacement))
						}
						onClose={() => setEditing(null)}
					/>
				</div>
			)}
			{errors.length > 0 && (
				<ul aria-label="query errors" className="mt-1 text-xs text-error">
					{errors.map((e) => (
						<li key={`${e.start}:${e.message}`}>{e.message}</li>
					))}
				</ul>
			)}
		</div>
	);
}

function Chip({
	term,
	errors,
	onEdit,
	onApply,
}: {
	term: QueryTerm;
	errors: readonly QueryError[];
	onEdit: () => void;
	onApply: (replacement: string) => void;
}) {
	return (
		<span
			className={`badge badge-sm relative gap-0 font-mono ${errors.length ? "badge-error badge-outline" : "badge-neutral"}`}
			data-term={term.raw}
		>
			<button
				type="button"
				aria-label={`edit ${term.raw}`}
				title={errors.map((e) => e.message).join("\n") || undefined}
				onClick={onEdit}
			>
				<Underlined term={term} errors={errors} />
			</button>
			<button
				type="button"
				className="ml-1 opacity-60"
				aria-label={`remove ${term.raw}`}
				onClick={() => onApply("")}
			>
				×
			</button>
		</span>
	);
}

/** The term's text with error spans wrapped in a wavy underline. */
function Underlined({
	term,
	errors,
}: {
	term: QueryTerm;
	errors: readonly QueryError[];
}) {
	const marked = new Array<boolean>(term.raw.length).fill(false);
	for (const e of errors) {
		for (
			let i = Math.max(e.start, term.start);
			i < Math.min(e.end, term.end);
			i++
		) {
			marked[i - term.start] = true;
		}
	}
	const parts: { at: number; text: string; error: boolean }[] = [];
	for (let i = 0; i < term.raw.length; i++) {
		const last = parts[parts.length - 1];
		const error = marked[i] === true;
		if (last && last.error === error) last.text += term.raw.charAt(i);
		else parts.push({ at: i, text: term.raw.charAt(i), error });
	}
	return (
		<>
			{parts.map((p) =>
				p.error ? (
					<span
						key={p.at}
						className="underline decoration-error decoration-wavy"
						data-error
					>
						{p.text}
					</span>
				) : (
					<span key={p.at}>{p.text}</span>
				),
			)}
		</>
	);
}
