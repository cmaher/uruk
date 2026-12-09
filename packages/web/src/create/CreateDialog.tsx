import {
	type createTicketRequest,
	DEFAULT_PRIORITY,
	TICKET_TYPES,
} from "@uruk/contract";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import type { z } from "zod";
import { settled, useApiMutation, useApiQuery } from "../api/queries.js";
import { Modal } from "../components/Modal.js";
import { TicketPicker } from "../components/TicketPicker.js";
import { useToasts } from "../toast.js";

/** localStorage: the project the last ticket was created in (the default next time). */
export const LAST_PROJECT_KEY = "uruk_last_project";
const PRIORITIES = [0, 1, 2, 3, 4] as const;

type CreateBody = z.input<typeof createTicketRequest>;

/**
 * Create a ticket. ⌘/Ctrl+Enter creates; "Create another" keeps the dialog
 * open with title and body cleared; otherwise it goes to the new ticket.
 * A failure keeps every value (the error is toasted).
 */
export function CreateDialog({ onClose }: { onClose: () => void }) {
	const projects = useApiQuery("listProjects");
	const features = useApiQuery("listFeatures", {});
	const create = useApiMutation("createTicket");
	const toasts = useToasts();
	const navigate = useNavigate();
	const titleRef = useRef<HTMLInputElement>(null);
	// Two ⌘⏎ before a re-render both see isPending false; this sees the first.
	const inFlight = useRef(false);

	const [project, setProject] = useState("");
	const [title, setTitle] = useState("");
	const [body, setBody] = useState("");
	const [type, setType] = useState<string>("task");
	const [priority, setPriority] = useState<number>(DEFAULT_PRIORITY);
	const [repo, setRepo] = useState("");
	const [parent, setParent] = useState("");
	const [feature, setFeature] = useState("");
	const [another, setAnother] = useState(false);
	const repos = useApiQuery(
		"listRepos",
		{ params: { key: project } },
		{ enabled: project !== "" },
	);

	// Default project: the last one used, else the first.
	useEffect(() => {
		if (project || !projects.data?.length) return;
		const last = localStorage.getItem(LAST_PROJECT_KEY);
		const keys = projects.data.map((p) => p.key);
		setProject(last && keys.includes(last) ? last : (keys[0] ?? ""));
	}, [project, projects.data]);

	const chooseProject = (key: string) => {
		setProject(key);
		setRepo("");
		setParent("");
	};

	const submit = async () => {
		if (!project || !title.trim() || inFlight.current) return;
		inFlight.current = true;
		const request: CreateBody = {
			project,
			title: title.trim(),
			type,
			priority,
		};
		if (body.trim()) request.body = body;
		if (repo) request.repo = repo;
		if (parent) request.parent = parent;
		if (feature) request.feature = feature;
		let created: { id: string } | undefined;
		const ok = await settled(
			create.mutateAsync({ body: request }).then((t) => {
				created = t;
			}),
		);
		inFlight.current = false;
		if (!ok || !created) return;
		localStorage.setItem(LAST_PROJECT_KEY, project);
		toasts.info(`created ${created.id}`);
		if (another) {
			setTitle("");
			setBody("");
			titleRef.current?.focus();
		} else {
			onClose();
			void navigate(`/t/${created.id}`);
		}
	};

	return (
		<Modal
			title="Create ticket"
			onClose={onClose}
			onKeyDown={(e) => {
				// Anywhere in the dialog, including its buttons and pickers.
				if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
					e.preventDefault();
					void submit();
				}
			}}
			actions={
				<button
					type="submit"
					form="create-ticket"
					className="btn btn-primary"
					disabled={!project || !title.trim() || create.isPending}
				>
					Create
				</button>
			}
		>
			<form
				id="create-ticket"
				className="grid gap-2"
				onSubmit={(e) => {
					e.preventDefault();
					void submit();
				}}
			>
				<input
					ref={titleRef}
					className="input input-sm w-full"
					aria-label="title"
					placeholder="Title"
					// biome-ignore lint/a11y/noAutofocus: the dialog opens to type a title
					autoFocus
					value={title}
					onChange={(e) => setTitle(e.target.value)}
				/>
				<textarea
					className="textarea textarea-sm h-28 w-full font-mono"
					aria-label="body"
					placeholder="Description (markdown)"
					value={body}
					onChange={(e) => setBody(e.target.value)}
				/>
				<div className="grid grid-cols-2 gap-2">
					<select
						className="select select-sm"
						aria-label="project"
						value={project}
						onChange={(e) => chooseProject(e.target.value)}
					>
						{projects.data?.map((p) => (
							<option key={p.key} value={p.key}>
								{p.key} — {p.name}
							</option>
						))}
					</select>
					<select
						className="select select-sm"
						aria-label="repo"
						value={repo}
						onChange={(e) => setRepo(e.target.value)}
					>
						<option value="">no repo</option>
						{project &&
							repos.data?.map((r) => <option key={r.name}>{r.name}</option>)}
					</select>
					<select
						className="select select-sm"
						aria-label="type"
						value={type}
						onChange={(e) => setType(e.target.value)}
					>
						{TICKET_TYPES.map((t) => (
							<option key={t}>{t}</option>
						))}
					</select>
					<select
						className="select select-sm"
						aria-label="priority"
						value={priority}
						onChange={(e) => setPriority(Number(e.target.value))}
					>
						{PRIORITIES.map((p) => (
							<option key={p} value={p}>
								P{p}
							</option>
						))}
					</select>
					<select
						className="select select-sm"
						aria-label="feature"
						value={feature}
						onChange={(e) => setFeature(e.target.value)}
					>
						<option value="">no feature</option>
						{features.data?.map((f) => (
							<option key={f.id} value={f.id}>
								{f.id} {f.title}
							</option>
						))}
					</select>
					{parent ? (
						<span className="flex items-center gap-1 text-sm">
							parent <span className="font-mono">{parent}</span>
							<button
								type="button"
								className="btn btn-ghost btn-xs"
								onClick={() => setParent("")}
							>
								clear
							</button>
						</span>
					) : (
						<TicketPicker
							project={project || undefined}
							label="parent"
							onPick={setParent}
						/>
					)}
				</div>
				<label className="label text-sm">
					<input
						type="checkbox"
						className="checkbox checkbox-sm"
						checked={another}
						onChange={(e) => setAnother(e.target.checked)}
					/>
					Create another
				</label>
			</form>
		</Modal>
	);
}
