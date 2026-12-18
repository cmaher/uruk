import { useState } from "react";
import { isComposing } from "../components/keys.js";
import { Modal } from "../components/Modal.js";

/**
 * Asks for a view name. `onSubmit` resolves true when saved; on false (the
 * error is toasted) the dialog stays open with the name kept.
 */
export function NameDialog({
	title,
	initial = "",
	submitLabel,
	onSubmit,
	onClose,
}: {
	title: string;
	initial?: string;
	submitLabel: string;
	onSubmit: (name: string) => Promise<boolean>;
	onClose: () => void;
}) {
	const [name, setName] = useState(initial);
	const [busy, setBusy] = useState(false);
	const submit = async () => {
		const trimmed = name.trim();
		if (!trimmed || busy) return;
		setBusy(true);
		const ok = await onSubmit(trimmed);
		setBusy(false);
		if (ok) onClose();
	};
	return (
		<Modal
			title={title}
			onClose={onClose}
			actions={
				<button
					type="button"
					className="btn btn-primary"
					disabled={!name.trim() || busy}
					onClick={() => void submit()}
				>
					{submitLabel}
				</button>
			}
		>
			<input
				className="input w-full"
				aria-label="view name"
				// biome-ignore lint/a11y/noAutofocus: the dialog exists to type this name
				autoFocus
				value={name}
				onChange={(e) => setName(e.target.value)}
				onKeyDown={(e) => {
					if (e.key === "Enter" && !isComposing(e.nativeEvent)) {
						e.preventDefault();
						void submit();
					}
				}}
			/>
		</Modal>
	);
}
