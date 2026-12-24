import { PRIORITIES } from "@uruk/contract";
import type { MouseEvent, ReactNode } from "react";
import { useApiQuery } from "../api/queries.js";
import { ProjectOptions } from "../projects/label.js";
import { statusTone } from "./StatusChip.js";

interface SelectProps {
	label: string;
	/** Size and width classes (default `select-xs`). */
	className?: string;
	disabled?: boolean;
	/** Tooltip (the full text of a truncated choice). */
	title?: string;
	/**
	 * Action menus (bulk edits): a disabled first option shown as the value,
	 * so every real choice fires `onChange`.
	 */
	placeholder?: string;
	onClick?: (e: MouseEvent<HTMLSelectElement>) => void;
}

function Select({
	label,
	className = "select-xs",
	disabled,
	title,
	placeholder,
	onClick,
	value,
	onChange,
	children,
}: SelectProps & {
	value: string;
	onChange: (value: string) => void;
	children: ReactNode;
}) {
	return (
		<select
			className={`select ${className}`}
			aria-label={label}
			disabled={disabled}
			title={title}
			value={placeholder === undefined ? value : ""}
			onClick={onClick}
			onChange={(e) => onChange(e.target.value)}
		>
			{placeholder !== undefined && (
				<option value="" disabled>
					{placeholder}
				</option>
			)}
			{children}
		</select>
	);
}

/** A choice among `statuses` (ticket or plan statuses). */
export function StatusSelect<S extends string>({
	statuses,
	value = "",
	onChange,
	className = "select-xs",
	...props
}: SelectProps & {
	statuses: readonly S[];
	value?: S | "";
	onChange: (status: S) => void;
}) {
	return (
		<Select
			{...props}
			className={`${className} ${statusTone(value, "select")}`}
			value={value}
			onChange={(v) => onChange(v as S)}
		>
			{statuses.map((s) => (
				<option key={s}>{s}</option>
			))}
		</Select>
	);
}

/** P0–P4 from the contract's PRIORITIES. */
export function PrioritySelect({
	value,
	onChange,
	...props
}: SelectProps & { value?: number; onChange: (priority: number) => void }) {
	return (
		<Select
			{...props}
			value={value === undefined ? "" : String(value)}
			onChange={(v) => onChange(Number(v))}
		>
			{PRIORITIES.map((p) => (
				<option key={p} value={p}>
					P{p}
				</option>
			))}
		</Select>
	);
}

/** Not a valid project key. */
const GENERAL = "__general__";

/**
 * A project key or General (`null`) for features and roadmaps. With
 * `allLabel` there is also an All choice (`undefined`).
 */
export function ProjectSelect({
	value,
	onChange,
	allLabel,
	...props
}: SelectProps & {
	value: string | null | undefined;
	onChange: (project: string | null | undefined) => void;
	allLabel?: string;
}) {
	const projects = useApiQuery("listProjects");
	const unlisted = value && !projects.data?.some((p) => p.key === value);
	return (
		<Select
			{...props}
			value={value === null ? GENERAL : (value ?? "")}
			onChange={(v) => onChange(v === GENERAL ? null : v || undefined)}
		>
			{allLabel !== undefined && <option value="">{allLabel}</option>}
			<option value={GENERAL}>General</option>
			{unlisted && <option value={value}>{value}</option>}
			<ProjectOptions projects={projects.data} keep={value} />
		</Select>
	);
}

const NO_FEATURE = "__none__";

/** A feature, or none (`null`); lists every feature. */
export function FeatureSelect({
	value = null,
	onChange,
	noneLabel = "none",
	...props
}: SelectProps & {
	value?: string | null;
	onChange: (feature: string | null) => void;
	noneLabel?: string;
}) {
	const features = useApiQuery("listFeatures", {});
	return (
		<Select
			{...props}
			value={value ?? NO_FEATURE}
			onChange={(v) => onChange(v === NO_FEATURE ? null : v)}
		>
			<option value={NO_FEATURE}>{noneLabel}</option>
			{features.data?.map((f) => (
				<option key={f.id} value={f.id}>
					{f.id} {f.title}
				</option>
			))}
		</Select>
	);
}

/** A roadmap, or none (`null`); lists every roadmap. */
export function RoadmapSelect({
	value,
	onChange,
	...props
}: SelectProps & {
	value: string | null;
	onChange: (roadmap: string | null) => void;
}) {
	const roadmaps = useApiQuery("listRoadmaps", {});
	const labelOf = (r: { id: string; title: string }) => `${r.id} ${r.title}`;
	const chosen = roadmaps.data?.find((r) => r.id === value);
	return (
		<Select
			{...props}
			title={chosen ? labelOf(chosen) : "no roadmap"}
			value={value ?? ""}
			onChange={(v) => onChange(v || null)}
		>
			<option value="">no roadmap</option>
			{roadmaps.data?.map((r) => (
				<option key={r.id} value={r.id} title={labelOf(r)}>
					{labelOf(r)}
				</option>
			))}
		</Select>
	);
}
