import { useState } from "react";
import { Markdown } from "../components/Markdown.js";

/** Markdown view; Edit opens a textarea with a Preview toggle. */
export function Body({
	body,
	onSave,
}: {
	body: string;
	/** A promise keeps the editor open until it settles; `false` keeps the draft. */
	onSave: (next: string) => unknown;
}) {
	const [draft, setDraft] = useState<string | null>(null);
	const [preview, setPreview] = useState(false);
	const [saving, setSaving] = useState(false);
	if (draft === null) {
		return (
			<section className="space-y-1">
				<div className="flex items-center justify-between">
					<h2 className="text-sm font-semibold opacity-70">Description</h2>
					<button
						type="button"
						className="btn btn-ghost btn-xs"
						onClick={() => setDraft(body)}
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
					aria-label="description"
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
						setDraft(null);
						setPreview(false);
					}}
				>
					Save
				</button>
				<button
					type="button"
					className="btn btn-ghost btn-xs"
					onClick={() => setDraft(null)}
				>
					Cancel
				</button>
			</div>
		</section>
	);
}
