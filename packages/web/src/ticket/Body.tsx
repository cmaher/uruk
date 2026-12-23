import { useState } from "react";
import { Markdown } from "../components/Markdown.js";

/** Markdown view; Edit opens a `BodyEditor`. */
export function Body({
	body,
	onSave,
}: {
	body: string;
	onSave: (next: string) => unknown;
}) {
	const [editing, setEditing] = useState(false);
	if (editing) {
		return (
			<BodyEditor
				label="description"
				body={body}
				onSave={onSave}
				onClose={() => setEditing(false)}
			/>
		);
	}
	return (
		<section className="space-y-1">
			<div className="flex items-center justify-between">
				<h2 className="text-sm font-semibold opacity-70">Description</h2>
				<button
					type="button"
					className="btn btn-ghost btn-xs"
					onClick={() => setEditing(true)}
				>
					Edit
				</button>
			</div>
			{body ? (
				<Markdown text={body} />
			) : (
				<p className="text-sm opacity-50">No description.</p>
			)}
		</section>
	);
}

/** A markdown textarea with a Preview toggle, starting from `body`; closes once saved or cancelled. */
export function BodyEditor({
	body,
	label,
	onSave,
	onClose,
}: {
	body: string;
	label: string;
	/** A promise keeps the editor open until it settles; `false` keeps the draft. */
	onSave: (next: string) => unknown;
	onClose: () => void;
}) {
	const [draft, setDraft] = useState(body);
	const [preview, setPreview] = useState(false);
	const [saving, setSaving] = useState(false);
	return (
		<section className="space-y-1">
			<div role="tablist" className="tabs tabs-border tabs-xs">
				<button
					type="button"
					role="tab"
					className={`tab ${preview ? "" : "tab-active"}`}
					onClick={() => setPreview(false)}
				>
					Write
				</button>
				<button
					type="button"
					role="tab"
					className={`tab ${preview ? "tab-active" : ""}`}
					onClick={() => setPreview(true)}
				>
					Preview
				</button>
			</div>
			{preview ? (
				<Markdown text={draft} />
			) : (
				<textarea
					className="textarea textarea-sm h-64 w-full font-mono"
					aria-label={label}
					value={draft}
					onChange={(e) => setDraft(e.target.value)}
				/>
			)}
			<div className="flex gap-1">
				<button
					type="button"
					className="btn btn-primary btn-xs"
					disabled={saving}
					onClick={async () => {
						if (draft !== body) {
							setSaving(true);
							const ok = await onSave(draft);
							setSaving(false);
							if (ok === false) return;
						}
						onClose();
					}}
				>
					Save
				</button>
				<button
					type="button"
					className="btn btn-ghost btn-xs"
					onClick={onClose}
				>
					Cancel
				</button>
			</div>
		</section>
	);
}
