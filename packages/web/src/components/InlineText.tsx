import { useEffect, useState } from "react";

/**
 * Text shown as a button; click to edit, Enter (or blur) saves, Escape cancels.
 * Empty input is not saved unless `allowEmpty`.
 */
export function InlineText({
	value,
	onSave,
	label,
	className = "",
	placeholder = "—",
	allowEmpty = false,
	onEditing,
}: {
	value: string;
	/** A promise keeps the editor open (read-only) until it settles; `false` keeps the draft. */
	onSave: (next: string) => unknown;
	label: string;
	className?: string;
	placeholder?: string;
	allowEmpty?: boolean;
	/** Told when the editor opens and closes; pass a stable function. */
	onEditing?: (editing: boolean) => void;
}) {
	const [draft, setDraft] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);
	const editing = draft !== null;
	useEffect(() => onEditing?.(editing), [editing, onEditing]);
	if (draft === null) {
		return (
			<button
				type="button"
				className={`cursor-text text-left hover:bg-base-200 ${className}`}
				aria-label={`edit ${label}`}
				onClick={() => setDraft(value)}
			>
				{value || <span className="opacity-50">{placeholder}</span>}
			</button>
		);
	}
	const commit = async () => {
		if (saving) return;
		const next = draft.trim();
		if (next === value || (!next && !allowEmpty)) {
			setDraft(null);
			return;
		}
		setSaving(true);
		const ok = await onSave(next);
		setSaving(false);
		if (ok !== false) setDraft(null);
	};
	return (
		<input
			className={`input input-sm w-full ${className}`}
			aria-label={label}
			value={draft}
			readOnly={saving}
			// biome-ignore lint/a11y/noAutofocus: the user just asked to edit this field
			autoFocus
			onChange={(e) => setDraft(e.target.value)}
			onBlur={() => void commit()}
			onKeyDown={(e) => {
				if (e.key === "Enter") void commit();
				if (e.key === "Escape" && !saving) setDraft(null);
			}}
		/>
	);
}
