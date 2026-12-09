import { type ReactNode, useEffect, useRef } from "react";

/** daisyUI modal rendered while mounted; Escape or the backdrop closes it. */
export function Modal({
	title,
	onClose,
	children,
	actions,
	closeLabel = "Cancel",
}: {
	title: string;
	onClose: () => void;
	children: ReactNode;
	actions: ReactNode;
	closeLabel?: string;
}) {
	// Escape closes it wherever focus is (it may open from a shortcut, with
	// focus still on the page); while open, global shortcuts stand down.
	const close = useRef(onClose);
	close.current = onClose;
	useEffect(() => {
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") close.current();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, []);
	return (
		<div className="modal modal-open" role="dialog" aria-label={title}>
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
