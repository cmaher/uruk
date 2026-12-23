import { useState } from "react";

/**
 * One-field "text + Add" form. `onAdd` gets the trimmed text and resolves
 * true when saved; only then is the field cleared (a failure keeps it, and
 * the error is toasted). `multiline` uses a textarea.
 */
export function AddForm({
	label,
	placeholder = `${label}…`,
	submitLabel = "Add",
	multiline = false,
	className = "",
	onAdd,
}: {
	label: string;
	placeholder?: string;
	submitLabel?: string;
	multiline?: boolean;
	className?: string;
	onAdd: (text: string) => Promise<boolean>;
}) {
	const [text, setText] = useState("");
	const [busy, setBusy] = useState(false);
	const field = {
		"aria-label": label,
		placeholder,
		value: text,
		onChange: (e: { target: { value: string } }) => setText(e.target.value),
	};
	return (
		<form
			className={`flex gap-1 ${className}`}
			onSubmit={async (e) => {
				e.preventDefault();
				const trimmed = text.trim();
				if (!trimmed || busy) return;
				setBusy(true);
				const ok = await onAdd(trimmed);
				setBusy(false);
				// Text typed since then is the next item: keep it.
				if (ok) setText((now) => (now === text ? "" : now));
			}}
		>
			{multiline ? (
				<textarea className="textarea textarea-xs flex-1" {...field} />
			) : (
				<input className="input input-xs flex-1" {...field} />
			)}
			<button type="submit" className="btn btn-xs" disabled={busy}>
				{submitLabel}
			</button>
		</form>
	);
}
