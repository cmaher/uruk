import type { Project, ProjectDeletion } from "@uruk/contract";
import { useRef, useState } from "react";
import { settled, useApiMutation, useApiQuery } from "../api/queries.js";
import { InlineText } from "../components/InlineText.js";
import { Loaded } from "../components/Loaded.js";
import { Modal } from "../components/Modal.js";
import { byProjectName } from "./label.js";

/**
 * `/projects`: list, create, edit name/root_dir, rename key, repos,
 * archive/unarchive; archived projects sit in a collapsed section below and
 * only they can be deleted.
 */
export function ProjectsPage() {
	const projects = useApiQuery("listProjects");
	return (
		<section className="max-w-4xl space-y-3">
			<h1 className="text-lg font-semibold">Projects</h1>
			<Loaded query={projects}>
				{(list) => {
					const sorted = byProjectName(list);
					const archived = sorted.filter((p) => p.archived_at);
					return (
						<div className="space-y-2">
							{sorted
								.filter((p) => !p.archived_at)
								.map((p) => (
									<ProjectCard key={p.key} project={p} />
								))}
							{archived.length > 0 && (
								<details className="space-y-2">
									<summary className="cursor-pointer text-sm opacity-70">
										Archived ({archived.length})
									</summary>
									{archived.map((p) => (
										<ProjectCard key={p.key} project={p} />
									))}
								</details>
							)}
						</div>
					);
				}}
			</Loaded>
			<CreateProject />
		</section>
	);
}

function CreateProject() {
	const create = useApiMutation("createProject");
	const [key, setKey] = useState("");
	const [name, setName] = useState("");
	const [rootDir, setRootDir] = useState("");
	return (
		<form
			className="flex flex-wrap gap-1"
			onSubmit={(e) => {
				e.preventDefault();
				if (!key.trim()) return;
				create.mutate(
					{
						body: {
							key: key.trim(),
							...(name.trim() && { name: name.trim() }),
							...(rootDir.trim() && { root_dir: rootDir.trim() }),
						},
					},
					{
						onSuccess: () => {
							setKey("");
							setName("");
							setRootDir("");
						},
					},
				);
			}}
		>
			<input
				className="input input-xs w-24"
				aria-label="new project key"
				placeholder="key"
				value={key}
				onChange={(e) => setKey(e.target.value)}
			/>
			<input
				className="input input-xs w-40"
				aria-label="new project name"
				placeholder="name"
				value={name}
				onChange={(e) => setName(e.target.value)}
			/>
			<input
				className="input input-xs flex-1"
				aria-label="new project root_dir"
				placeholder="root_dir"
				value={rootDir}
				onChange={(e) => setRootDir(e.target.value)}
			/>
			<button type="submit" className="btn btn-xs btn-primary">
				Create project
			</button>
		</form>
	);
}

function ProjectCard({ project }: { project: Project }) {
	const update = useApiMutation("updateProject");
	const [renaming, setRenaming] = useState(false);
	const [deleting, setDeleting] = useState(false);
	const deleteButton = useRef<HTMLButtonElement>(null);
	// Once a delete is sent, nothing here refetches the soon-gone project.
	const [gone, setGone] = useState(false);
	const params = { key: project.key };
	const archived = project.archived_at !== null;
	return (
		<div className="card card-border card-sm bg-base-100">
			<div className="card-body gap-1">
				<div className="flex flex-wrap items-center gap-2">
					<span className="badge badge-neutral font-mono">{project.key}</span>
					<InlineText
						label={`${project.key} name`}
						className="font-semibold"
						value={project.name}
						onSave={(name) =>
							settled(update.mutateAsync({ params, body: { name } }))
						}
					/>
					<button
						type="button"
						className="btn btn-ghost btn-xs ml-auto"
						onClick={() => setRenaming(true)}
					>
						Rename key…
					</button>
					<button
						type="button"
						className="btn btn-ghost btn-xs"
						disabled={update.isPending}
						onClick={() =>
							update.mutate({ params, body: { archived: !archived } })
						}
					>
						{archived ? "Unarchive" : "Archive"}
					</button>
					{archived && (
						<button
							ref={deleteButton}
							type="button"
							className="btn btn-ghost btn-xs text-error"
							onClick={() => setDeleting(true)}
						>
							Delete…
						</button>
					)}
				</div>
				<div className="flex items-center gap-2 text-sm">
					<span className="text-xs opacity-60">root_dir</span>
					<InlineText
						label={`${project.key} root_dir`}
						className="font-mono"
						value={project.root_dir ?? ""}
						allowEmpty
						onSave={(dir) =>
							settled(
								update.mutateAsync({ params, body: { root_dir: dir || null } }),
							)
						}
					/>
				</div>
				<Repos projectKey={project.key} enabled={!gone} />
			</div>
			{renaming && (
				<RenameDialog project={project} onClose={() => setRenaming(false)} />
			)}
			{deleting && (
				<DeleteDialog
					projectKey={project.key}
					gone={gone}
					onSend={setGone}
					onClose={() => {
						setDeleting(false);
						deleteButton.current?.focus();
					}}
				/>
			)}
		</div>
	);
}

/** Renaming re-keys every ticket ID; it says so before doing it. */
export function RenameDialog({
	project,
	onClose,
}: {
	project: Project;
	onClose: () => void;
}) {
	const rename = useApiMutation("renameProject");
	const [newKey, setNewKey] = useState("");
	const next = newKey.trim();
	return (
		<Modal
			title={`Rename project ${project.key}`}
			onClose={onClose}
			actions={
				<button
					type="button"
					className="btn btn-warning"
					disabled={!next || next === project.key || rename.isPending}
					onClick={() =>
						rename.mutate(
							{ params: { key: project.key }, body: { new_key: next } },
							{ onSuccess: onClose },
						)
					}
				>
					Rename
				</button>
			}
		>
			<div role="alert" className="alert alert-warning mb-2 text-sm">
				Every ticket ID changes from {project.key}-N to {next || "<new>"}-N. Old
				IDs keep working as aliases.
			</div>
			<input
				className="input input-sm w-full"
				aria-label="new key"
				placeholder="new key"
				value={newKey}
				onChange={(e) => setNewKey(e.target.value)}
			/>
		</Modal>
	);
}

const COUNTED: readonly [Exclude<keyof ProjectDeletion, "key">, string][] = [
	["tickets", "tickets"],
	["activities", "activities"],
	["meta", "metadata entries"],
	["edges", "links and blocks"],
	["aliases", "ID aliases"],
	["repos", "repos (files on disk stay)"],
	["unparented", "children in other projects made top-level"],
	["features", "features made general"],
	["roadmaps", "roadmaps made general"],
	["ideas", "ideas made general"],
];

/** Deleting is for good: shows what goes and needs the key typed first. */
function DeleteDialog({
	projectKey,
	gone,
	onSend,
	onClose,
}: {
	projectKey: string;
	gone: boolean;
	onSend: (sent: boolean) => void;
	onClose: () => void;
}) {
	const params = { key: projectKey };
	const counts = useApiQuery("projectDeletion", { params }, { enabled: !gone });
	const remove = useApiMutation("deleteProject", {
		onError: () => onSend(false),
	});
	const [typed, setTyped] = useState("");
	return (
		<Modal
			title={`Delete project ${projectKey}`}
			onClose={onClose}
			actions={
				<button
					type="button"
					className="btn btn-error"
					disabled={typed !== projectKey || !counts.data || gone}
					onClick={() => {
						onSend(true);
						remove.mutate({ params });
					}}
				>
					Delete
				</button>
			}
		>
			<div role="alert" className="alert alert-error mb-2 text-sm">
				This permanently deletes {projectKey} and everything in it. It cannot be
				undone.
			</div>
			{counts.data && (
				<ul aria-label="what is deleted" className="mb-2 text-sm">
					{COUNTED.map(([field, what]) => (
						<li key={field}>
							{counts.data[field]} {what}
						</li>
					))}
				</ul>
			)}
			<input
				// biome-ignore lint/a11y/noAutofocus: the dialog's one field; typing the key is the next step.
				autoFocus
				className="input input-sm w-full"
				aria-label="type the project key to confirm"
				placeholder={projectKey}
				value={typed}
				onChange={(e) => setTyped(e.target.value)}
			/>
		</Modal>
	);
}

function Repos({
	projectKey,
	enabled,
}: {
	projectKey: string;
	enabled: boolean;
}) {
	const params = { key: projectKey };
	const repos = useApiQuery("listRepos", { params }, { enabled });
	const add = useApiMutation("createRepo");
	const remove = useApiMutation("deleteRepo");
	const [name, setName] = useState("");
	const [path, setPath] = useState("");
	return (
		<div className="text-sm">
			<span className="text-xs opacity-60">repos</span>
			<ul aria-label={`${projectKey} repos`}>
				{repos.data?.map((r) => (
					<li key={r.name} className="flex items-center gap-2">
						<span className="font-mono">{r.name}</span>
						<span className="opacity-60">{r.path}</span>
						<button
							type="button"
							className="btn btn-ghost btn-xs"
							aria-label={`remove repo ${r.name}`}
							onClick={() =>
								remove.mutate({ params: { key: projectKey, name: r.name } })
							}
						>
							×
						</button>
					</li>
				))}
			</ul>
			<form
				className="flex gap-1"
				onSubmit={(e) => {
					e.preventDefault();
					if (!name.trim()) return;
					add.mutate(
						{
							params,
							body: {
								name: name.trim(),
								...(path.trim() && { path: path.trim() }),
							},
						},
						{
							onSuccess: () => {
								setName("");
								setPath("");
							},
						},
					);
				}}
			>
				<input
					className="input input-xs w-32"
					aria-label={`${projectKey} repo name`}
					placeholder="repo name"
					value={name}
					onChange={(e) => setName(e.target.value)}
				/>
				<input
					className="input input-xs flex-1"
					aria-label={`${projectKey} repo path`}
					placeholder="path (default: name)"
					value={path}
					onChange={(e) => setPath(e.target.value)}
				/>
				<button type="submit" className="btn btn-xs">
					Add repo
				</button>
			</form>
		</div>
	);
}
