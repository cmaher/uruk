import type { QueryTerm } from "@uruk/contract";
import { type ReactNode, useState } from "react";
import { useApiQuery } from "../api/queries.js";
import { isComposing } from "../components/keys.js";
import { TicketPicker } from "../components/TicketPicker.js";
import { pickable } from "../projects/label.js";
import { resolveKey, termText } from "./edit.js";
import { DATE_PRESETS, STATIC_VALUES } from "./suggest.js";

const MAX_OPTIONS = 20;
const ENUM_KEYS = ["status", "type", "prio", "is"];

/**
 * The picker for one chip, chosen by key: multi-select for enums, project and
 * feature lists (searchable, first 20 shown), a ticket search for
 * parent/under, presets for dates, raw text for everything else.
 * `onApply` gets the new term text ("" removes it).
 */
export function TermEditor({
	term,
	onApply,
	onClose,
}: {
	term: QueryTerm;
	onApply: (text: string) => void;
	onClose: () => void;
}) {
	const key = term.key === null ? null : resolveKey(term.key);
	const [values, setValues] = useState(() => term.values.map((v) => v.text));
	const [negated, setNegated] = useState(term.negated);
	const [raw, setRaw] = useState(term.raw);

	let body: ReactNode;
	let apply = () =>
		onApply(key ? termText(negated, term.key ?? key, values) : raw);
	if (key && ENUM_KEYS.includes(key)) {
		body = (
			<Choices
				options={withExtras(STATIC_VALUES[key] ?? [], values)}
				values={values}
				onChange={setValues}
			/>
		);
	} else if (key === "project") {
		body = (
			<ProjectChoices
				values={values}
				onChange={setValues}
				applied={term.values.map((v) => v.text)}
			/>
		);
	} else if (key === "feature") {
		body = <FeatureChoices values={values} onChange={setValues} />;
	} else if (key === "parent" || key === "under") {
		body = (
			<div className="grid gap-1">
				<Choices options={values} values={values} onChange={setValues} />
				<TicketPicker
					label={`add ${key} ticket`}
					exclude={values}
					onPick={(id) => setValues([...values, id])}
				/>
			</div>
		);
	} else if (key === "created" || key === "updated") {
		body = (
			<div className="flex flex-wrap gap-1">
				{DATE_PRESETS.map((p) => (
					<button
						key={p}
						type="button"
						className={`btn btn-xs ${values.includes(p) ? "btn-primary" : ""}`}
						onClick={() => setValues([p])}
					>
						{p}
					</button>
				))}
				<Choices
					options={withExtras(
						[],
						values.filter((v) => !isPreset(v)),
					)}
					values={values}
					onChange={setValues}
				/>
			</div>
		);
	} else {
		apply = () => onApply(raw);
		body = (
			<input
				className="input input-xs w-full font-mono"
				aria-label="term"
				value={raw}
				onChange={(e) => setRaw(e.target.value)}
				onKeyDown={(e) => e.key === "Enter" && onApply(raw)}
			/>
		);
	}
	return (
		<div
			className="card card-border absolute top-full left-0 z-20 mt-1 w-64 bg-base-100 p-2 shadow"
			role="dialog"
			aria-label={`edit ${term.raw}`}
			onKeyDown={(e) => {
				if (e.key !== "Escape" || isComposing(e.nativeEvent)) return;
				e.preventDefault();
				onClose();
			}}
		>
			{body}
			<div className="mt-2 flex items-center gap-1">
				{!isRaw(key) && (
					<label className="label mr-auto text-xs">
						<input
							type="checkbox"
							className="checkbox checkbox-xs"
							checked={negated}
							onChange={(e) => setNegated(e.target.checked)}
						/>
						not
					</label>
				)}
				<button
					type="button"
					className="btn btn-ghost btn-xs ml-auto"
					onClick={onClose}
				>
					Cancel
				</button>
				<button
					type="button"
					className="btn btn-primary btn-xs"
					onClick={apply}
				>
					Apply
				</button>
			</div>
		</div>
	);
}

/**
 * The options plus any current value they don't list (`<2`, an alias like
 * `epic`, odd case), so every value in the term is visible and can be unchecked.
 */
function withExtras(
	options: readonly string[],
	values: readonly string[],
): string[] {
	return [...options, ...values.filter((v) => !options.includes(v))];
}

function isPreset(value: string): boolean {
	return (DATE_PRESETS as readonly string[]).includes(value);
}

function isRaw(key: string | null): boolean {
	return (
		key === null ||
		!(
			ENUM_KEYS.includes(key) ||
			["project", "feature", "parent", "under", "created", "updated"].includes(
				key,
			)
		)
	);
}

/** Checkbox multi-select; `values` keeps the order chosen. */
function Choices({
	options,
	values,
	onChange,
	labels = {},
	nameFirst = false,
}: {
	options: readonly string[];
	values: readonly string[];
	onChange: (values: string[]) => void;
	labels?: Readonly<Record<string, string>>;
	/** Show the label as the name and the value as secondary text (projects). */
	nameFirst?: boolean;
}) {
	return (
		<ul className="max-h-48 overflow-y-auto">
			{options.map((o) => {
				const label = labels[o];
				const name = label ? (
					<span
						className={
							nameFirst ? "min-w-0 truncate" : "min-w-0 truncate opacity-60"
						}
						title={label}
					>
						{label}
					</span>
				) : null;
				const id =
					nameFirst && label === o ? null : (
						<span
							className={`shrink-0 font-mono ${nameFirst ? "opacity-60" : ""}`}
						>
							{o}
						</span>
					);
				return (
					<li key={o}>
						<label className="label flex w-full min-w-0 text-sm">
							<input
								type="checkbox"
								className="checkbox checkbox-xs shrink-0"
								checked={values.includes(o)}
								onChange={(e) =>
									onChange(
										e.target.checked
											? [...values, o]
											: values.filter((v) => v !== o),
									)
								}
							/>
							{nameFirst ? name : id}
							{nameFirst ? id : name}
						</label>
					</li>
				);
			})}
		</ul>
	);
}

/** A search box over options from the API, chosen values always listed first. */
function SearchChoices({
	options,
	values,
	onChange,
	label,
	nameFirst,
}: {
	options: readonly { id: string; title: string }[];
	values: readonly string[];
	onChange: (values: string[]) => void;
	label: string;
	nameFirst?: boolean;
}) {
	const [search, setSearch] = useState("");
	const needle = search.trim().toLowerCase();
	const matches = options
		.filter(
			(o) =>
				!values.includes(o.id) &&
				(o.id.toLowerCase().includes(needle) ||
					o.title.toLowerCase().includes(needle)),
		)
		.slice(0, MAX_OPTIONS);
	const labels = Object.fromEntries(options.map((o) => [o.id, o.title]));
	return (
		<div className="grid gap-1">
			<input
				className="input input-xs"
				aria-label={label}
				placeholder={label}
				value={search}
				onChange={(e) => setSearch(e.target.value)}
			/>
			<Choices
				options={[...values, ...matches.map((o) => o.id)]}
				values={values}
				onChange={onChange}
				labels={labels}
				nameFirst={nameFirst}
			/>
		</div>
	);
}

/** Active projects, plus archived ones the applied term names (unchecking one keeps it listed). */
function ProjectChoices({
	applied,
	...props
}: {
	values: readonly string[];
	onChange: (v: string[]) => void;
	applied: readonly string[];
}) {
	const projects = useApiQuery("listProjects");
	const options = pickable(projects.data, applied).map((p) => ({
		id: p.key,
		title: p.name,
	}));
	return (
		<SearchChoices
			{...props}
			options={options}
			label="search projects"
			nameFirst
		/>
	);
}

function FeatureChoices(props: {
	values: readonly string[];
	onChange: (v: string[]) => void;
}) {
	const features = useApiQuery("listFeatures", {});
	const options = [
		{ id: "none", title: "no feature" },
		...(features.data ?? []).map((f) => ({ id: f.id, title: f.title })),
	];
	return <SearchChoices {...props} options={options} label="search features" />;
}
