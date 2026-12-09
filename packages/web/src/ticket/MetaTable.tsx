import type { TicketDetail } from "@uruk/contract";
import { useState } from "react";
import { settled, useApiMutation } from "../api/queries.js";
import { InlineText } from "../components/InlineText.js";

/** Key/value meta: click a value to edit, × to remove, a row to add. */
export function MetaTable({ ticket }: { ticket: TicketDetail }) {
	const set = useApiMutation("setMeta");
	const remove = useApiMutation("deleteMeta");
	const [key, setKey] = useState("");
	const [value, setValue] = useState("");
	const save = (k: string, v: string) =>
		settled(
			set.mutateAsync({
				params: { ref: ticket.id, key: k },
				body: { value: v },
			}),
		);
	return (
		<section>
			<h2 className="text-sm font-semibold opacity-70">Meta</h2>
			<table className="table table-xs">
				<tbody>
					{Object.entries(ticket.meta).map(([k, v]) => (
						<tr key={k}>
							<td className="font-mono">{k}</td>
							{/* max-w-0 + w-full: the value takes the rest and wraps, never widening the page. */}
							<td className="w-full max-w-0">
								<InlineText
									className="whitespace-pre-wrap [overflow-wrap:anywhere]"
									label={`meta ${k}`}
									value={v}
									allowEmpty
									onSave={(next) => save(k, next)}
								/>
							</td>
							<td>
								<button
									type="button"
									className="btn btn-ghost btn-xs"
									aria-label={`remove meta ${k}`}
									onClick={() =>
										remove.mutate({ params: { ref: ticket.id, key: k } })
									}
								>
									×
								</button>
							</td>
						</tr>
					))}
				</tbody>
			</table>
			<form
				className="flex gap-1"
				onSubmit={(e) => {
					e.preventDefault();
					if (!key.trim()) return;
					save(key.trim(), value);
					setKey("");
					setValue("");
				}}
			>
				<input
					className="input input-xs w-32"
					aria-label="meta key"
					placeholder="key"
					value={key}
					onChange={(e) => setKey(e.target.value)}
				/>
				<input
					className="input input-xs flex-1"
					aria-label="meta value"
					placeholder="value"
					value={value}
					onChange={(e) => setValue(e.target.value)}
				/>
				<button type="submit" className="btn btn-xs">
					Set
				</button>
			</form>
		</section>
	);
}
