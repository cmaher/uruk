import type { Idea } from "@uruk/contract";
import { useState } from "react";
import { useApiMutation } from "../api/queries.js";
import { Modal } from "../components/Modal.js";
import { RoadmapSelect } from "../components/selects.js";
import { useToasts } from "../toast.js";

/** Turns an open idea into a feature (optionally in a roadmap) or a roadmap. */
export function PromoteDialog({
	idea,
	onClose,
}: {
	idea: Idea;
	onClose: () => void;
}) {
	const toasts = useToasts();
	const [to, setTo] = useState<"feature" | "roadmap">("feature");
	const [roadmap, setRoadmap] = useState<string | null>(null);
	const promote = useApiMutation("promoteIdea", {
		// Not on `mutate`: the open list has dropped the idea by then.
		onSuccess: (i) => {
			toasts.info(`${i.id} became ${i.promoted_to}`);
			onClose();
		},
	});
	return (
		<Modal
			title={`Promote ${idea.id}`}
			onClose={onClose}
			actions={
				<button
					type="button"
					className="btn btn-primary"
					disabled={promote.isPending}
					onClick={() =>
						promote.mutate({
							params: { ref: idea.id },
							body:
								to === "roadmap" ? { to } : { to, ...(roadmap && { roadmap }) },
						})
					}
				>
					Promote
				</button>
			}
		>
			<div className="grid gap-2">
				<select
					className="select select-sm w-full"
					aria-label="promote to"
					value={to}
					onChange={(e) => setTo(e.target.value as typeof to)}
				>
					<option value="feature">Feature</option>
					<option value="roadmap">Roadmap</option>
				</select>
				{to === "feature" && (
					<RoadmapSelect
						className="select-sm w-full"
						label="in roadmap"
						value={roadmap}
						onChange={setRoadmap}
					/>
				)}
				<p className="text-xs opacity-70">
					Created in {idea.project ?? "General"} with this title and notes.
				</p>
			</div>
		</Modal>
	);
}
