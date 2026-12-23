import { type Idea, parsePlanRef } from "@uruk/contract";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { settled, useApiMutation } from "../api/queries.js";
import { InlineText } from "../components/InlineText.js";
import { Markdown } from "../components/Markdown.js";
import { ProjectSelect } from "../components/selects.js";
import { useMoveItem } from "../planning/project.js";
import { BodyEditor } from "../ticket/Body.js";
import { useToasts } from "../toast.js";
import { PromoteDialog } from "./PromoteDialog.js";

/** Notes longer than this (or with more lines) start shortened in the list. */
const SHORT_CHARS = 300;
const SHORT_LINES = 4;

/**
 * One idea with its actions; `full` never shortens the notes. `onEditing`
 * (a stable function) hears when its title or notes start and stop being edited.
 */
export function IdeaCard({
	idea,
	full,
	onEditing,
}: {
	idea: Idea;
	full?: boolean;
	onEditing?: (editing: boolean) => void;
}) {
	const toasts = useToasts();
	const update = useApiMutation("updateIdea");
	const { move, pending: moving } = useMoveItem("updateIdea");
	const drop = useApiMutation("dropIdea", {
		onSuccess: (i) => toasts.info(`dropped ${i.id}`),
	});
	const restore = useApiMutation("restoreIdea", {
		onSuccess: (i) => toasts.info(`restored ${i.id}`),
	});
	const [titleOpen, setTitleOpen] = useState(false);
	const [notesOpen, setNotesOpen] = useState(false);
	const editing = titleOpen || notesOpen;
	useEffect(() => onEditing?.(editing), [editing, onEditing]);
	const [promoting, setPromoting] = useState(false);
	const params = { ref: idea.id };
	const save = (body: { title?: string; body?: string }) =>
		settled(update.mutateAsync({ params, body }));
	const pending = moving || drop.isPending || restore.isPending;
	const action = {
		type: "button",
		className: "btn btn-ghost btn-xs",
		disabled: pending,
	} as const;
	return (
		<div className="space-y-1">
			<div className="flex flex-wrap items-center gap-2">
				<Link className="link font-mono text-xs" to={`/ideas/${idea.id}`}>
					{idea.id}
				</Link>
				<div className="min-w-48 flex-1">
					<InlineText
						label={`${idea.id} title`}
						className={full ? "text-lg font-semibold" : "font-medium"}
						value={idea.title}
						onSave={(title) => save({ title })}
						onEditing={setTitleOpen}
					/>
				</div>
				{idea.promoted_to && (
					<span className="text-xs">
						became{" "}
						<Link className="link font-mono" to={promotedUrl(idea.promoted_to)}>
							{idea.promoted_to}
						</Link>
					</span>
				)}
				{idea.status === "dropped" && (
					<span className="badge badge-xs">dropped</span>
				)}
				<ProjectSelect
					className="select-xs w-28"
					label={`${idea.id} project`}
					disabled={pending}
					value={idea.project}
					onChange={(project) => move(idea.id, project)}
				/>
				{idea.status === "open" && (
					<>
						<button
							{...action}
							// It copies the saved notes, not the draft.
							disabled={pending || notesOpen}
							title={notesOpen ? "Save or cancel the notes first" : undefined}
							onClick={() => setPromoting(true)}
						>
							Promote…
						</button>
						<button {...action} onClick={() => drop.mutate({ params })}>
							Drop
						</button>
					</>
				)}
				{idea.status === "dropped" && (
					<button {...action} onClick={() => restore.mutate({ params })}>
						Restore
					</button>
				)}
			</div>
			{notesOpen ? (
				<BodyEditor
					label={`${idea.id} notes`}
					body={idea.body}
					onSave={(body) => save({ body })}
					onClose={() => setNotesOpen(false)}
				/>
			) : (
				<Notes text={idea.body} full={full} onEdit={() => setNotesOpen(true)} />
			)}
			{promoting && (
				<PromoteDialog idea={idea} onClose={() => setPromoting(false)} />
			)}
		</div>
	);
}

function Notes({
	text,
	full,
	onEdit,
}: {
	text: string;
	full?: boolean;
	onEdit: () => void;
}) {
	const [open, setOpen] = useState(false);
	const long =
		!full &&
		(text.length > SHORT_CHARS || text.split("\n").length > SHORT_LINES);
	return (
		<div>
			{text && (
				<div
					className={
						long && !open
							? "max-h-24 overflow-hidden mask-b-from-50% opacity-80"
							: "opacity-80"
					}
				>
					<Markdown text={text} />
				</div>
			)}
			<div className="flex gap-1">
				{long && (
					<button
						type="button"
						className="btn btn-ghost btn-xs"
						aria-expanded={open}
						onClick={() => setOpen(!open)}
					>
						{open ? "Show less" : "Show more"}
					</button>
				)}
				<button
					type="button"
					className="btn btn-ghost btn-xs opacity-60"
					onClick={onEdit}
				>
					{text ? "Edit notes" : "Add notes"}
				</button>
			</div>
		</div>
	);
}

/** A feature has its own page; a roadmap is a row of `/roadmaps`. */
function promotedUrl(id: string): string {
	return parsePlanRef("F", id) ? `/features/${id}` : `/roadmaps#${id}`;
}
