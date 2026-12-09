import {
	type KeyboardEvent as ReactKeyboardEvent,
	type ReactNode,
	useEffect,
	useRef,
} from "react";
import { isComposing } from "./keys.js";

/** daisyUI modal rendered while mounted; Escape or the backdrop closes it. */
export function Modal({
	title,
	onClose,
	children,
	actions,
	closeLabel = "Cancel",
	onKeyDown,
}: {
	title: string;
	onClose: () => void;
	children: ReactNode;
	actions: ReactNode;
	closeLabel?: string;
	/** Keys anywhere in the dialog (e.g. ⌘⏎ to submit). */
	onKeyDown?: (e: ReactKeyboardEvent<HTMLDivElement>) => void;
}) {
	// Escape closes it wherever focus is (it may open from a shortcut, with
	// focus still on the page); while open, global shortcuts stand down. An
	// Escape that ends an IME composition, or that a picker inside already
	// used to close itself (preventDefault), is not for the dialog.
	const close = useRef(onClose);
	close.current = onClose;
	useEffect(() => {
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key !== "Escape" || e.defaultPrevented || isComposing(e)) return;
			close.current();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, []);
	return (
		<div
			className="modal modal-open"
			role="dialog"
			aria-label={title}
			onKeyDown={onKeyDown}
		>
			<div className="modal-box">
				<h3 className="mb-2 text-lg font-bold">{title}</h3>
				{children}
				<div className="modal-action">
					<button type="button" className="btn btn-ghost" onClick={onClose}>
						{closeLabel}
					</button>
					{actions}
				</div>
			</div>
			<button
				type="button"
				className="modal-backdrop"
				aria-label="close"
				onClick={onClose}
			/>
		</div>
	);
}
