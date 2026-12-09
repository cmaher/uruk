import { Modal } from "../components/Modal.js";
import { SHORTCUTS } from "./registry.js";

export function HelpOverlay({ onClose }: { onClose: () => void }) {
	return (
		<Modal
			title="Keyboard shortcuts"
			onClose={onClose}
			closeLabel="Close"
			actions={null}
		>
			<table className="table table-sm" aria-label="shortcuts">
				<tbody>
					{SHORTCUTS.map((s) => (
						<tr key={s.keys}>
							<td>
								<kbd className="kbd kbd-sm">{s.keys}</kbd>
							</td>
							<td>{s.description}</td>
						</tr>
					))}
				</tbody>
			</table>
		</Modal>
	);
}
