import type { ReactNode } from "react";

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
	return (
		<div
			className="modal modal-open"
			role="dialog"
			aria-label={title}
			onKeyDown={(e) => e.key === "Escape" && onClose()}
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
