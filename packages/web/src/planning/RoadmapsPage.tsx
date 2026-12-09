import {
	type Feature,
	PLAN_STATUSES,
	type PlanStatus,
	type Roadmap,
} from "@uruk/contract";
import { useState } from "react";
import { Link } from "react-router";
import {
	apiKey,
	settled,
	useApiMutation,
	useApiQuery,
} from "../api/queries.js";
import { InlineText } from "../components/InlineText.js";
import { Loaded } from "../components/Loaded.js";
import { RankList } from "../components/RankList.js";
import { byRank, useOptimisticRank } from "../components/rank.js";
import { ProgressBar } from "./ProgressBar.js";

const ROADMAPS_KEY = apiKey("listRoadmaps", {});
const FEATURES_KEY = apiKey("listFeatures", {});

export function StatusSelect({
	value,
	onChange,
	label,
}: {
	value: PlanStatus;
	onChange: (status: PlanStatus) => void;
	label: string;
}) {
	return (
		<select
			className="select select-xs w-28"
			aria-label={label}
			value={value}
			onChange={(e) => onChange(e.target.value as PlanStatus)}
		>
			{PLAN_STATUSES.map((s) => (
				<option key={s}>{s}</option>
			))}
		</select>
	);
}

/** One-line "title + Add" form. */
function AddForm({
	label,
	onAdd,
}: {
	label: string;
	onAdd: (title: string) => void;
}) {
	const [title, setTitle] = useState("");
	return (
		<form
			className="flex gap-1"
			onSubmit={(e) => {
				e.preventDefault();
				if (!title.trim()) return;
				onAdd(title.trim());
				setTitle("");
			}}
		>
			<input
				className="input input-xs flex-1"
				aria-label={label}
				placeholder={`${label}…`}
				value={title}
				onChange={(e) => setTitle(e.target.value)}
			/>
			<button type="submit" className="btn btn-xs">
				Add
			</button>
		</form>
	);
}

/** `/roadmaps`: the ranked roadmap tree, each with its ranked features. */
export function RoadmapsPage() {
	const roadmaps = useApiQuery("listRoadmaps", {});
	const features = useApiQuery("listFeatures", {});
	const createRoadmap = useApiMutation("createRoadmap");
	return (
		<section className="max-w-4xl space-y-3">
			<h1 className="text-lg font-semibold">Roadmaps</h1>
			<Loaded query={roadmaps}>
				{(all) => (
					<Loaded query={features}>
						{(feats) => (
							<>
								<RoadmapLevel parent={null} roadmaps={all} features={feats} />
								<FeatureList roadmap={null} features={feats} />
							</>
						)}
					</Loaded>
				)}
			</Loaded>
			<AddForm
				label="New roadmap"
				onAdd={(title) => createRoadmap.mutate({ body: { title } })}
			/>
		</section>
	);
}

function RoadmapLevel({
	parent,
	roadmaps,
	features,
}: {
	parent: string | null;
	roadmaps: readonly Roadmap[];
	features: readonly Feature[];
}) {
	const move = useOptimisticRank<Roadmap>(
		"rankRoadmap",
		ROADMAPS_KEY,
		(a, b) => a.parent === b.parent,
	);
	const level = roadmaps.filter((r) => r.parent === parent).sort(byRank);
	if (level.length === 0) return null;
	return (
		<RankList
			label={parent ? `roadmaps under ${parent}` : "roadmaps"}
			items={level}
			onMove={move}
			render={(r) => (
				<RoadmapNode roadmap={r} roadmaps={roadmaps} features={features} />
			)}
		/>
	);
}

function RoadmapNode({
	roadmap,
	roadmaps,
	features,
}: {
	roadmap: Roadmap;
	roadmaps: readonly Roadmap[];
	features: readonly Feature[];
}) {
	const update = useApiMutation("updateRoadmap");
	const createFeature = useApiMutation("createFeature");
	const createRoadmap = useApiMutation("createRoadmap");
	const save = (body: { title?: string; status?: PlanStatus }) =>
		settled(update.mutateAsync({ params: { ref: roadmap.id }, body }));
	return (
		<div className="min-w-0 flex-1 space-y-1">
			<div className="flex flex-wrap items-center gap-2">
				<span className="font-mono text-xs opacity-60">{roadmap.id}</span>
				<InlineText
					label={`${roadmap.id} title`}
					className="font-semibold"
					value={roadmap.title}
					onSave={(title) => save({ title })}
				/>
				<StatusSelect
					label={`${roadmap.id} status`}
					value={roadmap.status}
					onChange={(status) => save({ status })}
				/>
				<ProgressBar counts={roadmap.ticket_counts} />
			</div>
			<div className="ml-4 space-y-1 border-l border-base-300 pl-2">
				<FeatureList roadmap={roadmap.id} features={features} />
				<RoadmapLevel
					parent={roadmap.id}
					roadmaps={roadmaps}
					features={features}
				/>
				<div className="grid gap-1 sm:grid-cols-2">
					<AddForm
						label={`New feature in ${roadmap.id}`}
						onAdd={(title) =>
							createFeature.mutate({ body: { title, roadmap: roadmap.id } })
						}
					/>
					<AddForm
						label={`New roadmap under ${roadmap.id}`}
						onAdd={(title) =>
							createRoadmap.mutate({ body: { title, parent: roadmap.id } })
						}
					/>
				</div>
			</div>
		</div>
	);
}

/** Ranked features of one roadmap (or those with none, under "No roadmap"). */
function FeatureList({
	roadmap,
	features,
}: {
	roadmap: string | null;
	features: readonly Feature[];
}) {
	const move = useOptimisticRank<Feature>(
		"rankFeature",
		FEATURES_KEY,
		(a, b) => a.roadmap === b.roadmap,
	);
	const update = useApiMutation("updateFeature");
	const list = features.filter((f) => f.roadmap === roadmap).sort(byRank);
	if (list.length === 0) return null;
	return (
		<div>
			{roadmap === null && (
				<h2 className="text-sm font-semibold opacity-70">No roadmap</h2>
			)}
			<RankList
				label={`features in ${roadmap ?? "no roadmap"}`}
				items={list}
				onMove={move}
				render={(f) => (
					<div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
						<Link className="link font-mono text-xs" to={`/features/${f.id}`}>
							{f.id}
						</Link>
						<InlineText
							label={`${f.id} title`}
							value={f.title}
							onSave={(title) =>
								settled(
									update.mutateAsync({
										params: { ref: f.id },
										body: { title },
									}),
								)
							}
						/>
						<StatusSelect
							label={`${f.id} status`}
							value={f.status}
							onChange={(status) =>
								update.mutate({ params: { ref: f.id }, body: { status } })
							}
						/>
						<ProgressBar counts={f.ticket_counts} />
					</div>
				)}
			/>
		</div>
	);
}
