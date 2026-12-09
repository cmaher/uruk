import { useState } from "react";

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
}: {
	value: string;
	onSave: (next: string) => void;
	label: string;
	className?: string;
	placeholder?: string;
	allowEmpty?: boolean;
}) {
	const [draft, setDraft] = useState<string | null>(null);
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
	const commit = () => {
		const next = draft.trim();
		setDraft(null);
		if (next !== value && (next || allowEmpty)) onSave(next);
	};
	return (
		<input
			className={`input input-sm w-full ${className}`}
			aria-label={label}
			value={draft}
			// biome-ignore lint/a11y/noAutofocus: the user just asked to edit this field
			autoFocus
			onChange={(e) => setDraft(e.target.value)}
			onBlur={commit}
			onKeyDown={(e) => {
				if (e.key === "Enter") commit();
				if (e.key === "Escape") setDraft(null);
			}}
		/>
	);
}
