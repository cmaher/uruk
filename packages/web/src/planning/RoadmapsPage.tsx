import {
	type Feature,
	PLAN_STATUSES,
	type PlanStatus,
	type Roadmap,
} from "@uruk/contract";
import { useCallback } from "react";
import { Link, useLocation } from "react-router";
import {
	apiKey,
	settled,
	useApiMutation,
	useApiQuery,
} from "../api/queries.js";
import { AddForm } from "../components/AddForm.js";
import { InlineText } from "../components/InlineText.js";
import { Loaded } from "../components/Loaded.js";
import { RankList } from "../components/RankList.js";
import { byRank, useOptimisticRank } from "../components/rank.js";
import { ProjectSelect, StatusSelect } from "../components/selects.js";
import { FromIdea } from "./FromIdea.js";
import { ProgressBar } from "./ProgressBar.js";
import {
	hiddenParents,
	inFilter,
	useMoveItem,
	usePlanFilter,
} from "./project.js";

const ROADMAPS_KEY = apiKey("listRoadmaps", {});
const FEATURES_KEY = apiKey("listFeatures", {});

/**
 * `/roadmaps`: the ranked roadmap tree, each with its ranked features,
 * filtered by project. The filter picks from the full cached lists, so
 * optimistic ranking sees the hidden siblings too.
 */
export function RoadmapsPage() {
	const roadmaps = useApiQuery("listRoadmaps", {});
	const features = useApiQuery("listFeatures", {});
	const createRoadmap = useApiMutation("createRoadmap");
	const [filter, setFilter] = usePlanFilter();
	return (
		<section className="max-w-4xl space-y-3">
			<div className="flex flex-wrap items-center gap-2">
				<h1 className="text-lg font-semibold">Roadmaps</h1>
				<ProjectSelect
					label="filter by project"
					className="select-sm w-44"
					allLabel="All"
					value={filter}
					onChange={setFilter}
				/>
			</div>
			<Loaded query={roadmaps}>
				{(all) => (
					<Loaded query={features}>
						{(feats) => (
							<PlanTree
								all={all}
								roadmaps={inFilter(all, filter)}
								features={inFilter(feats, filter)}
							/>
						)}
					</Loaded>
				)}
			</Loaded>
			<AddForm
				label="New roadmap"
				onAdd={(title) =>
					settled(
						createRoadmap.mutateAsync({ body: { title, project: filter } }),
					)
				}
			/>
		</section>
	);
}

/** The shown items; those whose roadmap is filtered out follow at the top level, under its name. */
function PlanTree({
	all,
	roadmaps,
	features,
}: {
	all: readonly Roadmap[];
	roadmaps: readonly Roadmap[];
	features: readonly Feature[];
}) {
	if (roadmaps.length + features.length === 0) {
		return <p className="text-sm opacity-50">No roadmaps or features here.</p>;
	}
	return (
		<>
			<RoadmapLevel parent={null} roadmaps={roadmaps} features={features} />
			<FeatureList roadmap={null} features={features} />
			{hiddenParents(all, roadmaps, features).map(({ id, title }) => (
				<section key={id}>
					<h2 className="text-sm font-semibold opacity-70">
						In <span className="font-mono">{id}</span> {title}
					</h2>
					<RoadmapLevel parent={id} roadmaps={roadmaps} features={features} />
					<FeatureList roadmap={id} features={features} />
				</section>
			))}
		</>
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
	const { move, pending } = useMoveItem("updateRoadmap");
	const createFeature = useApiMutation("createFeature");
	const createRoadmap = useApiMutation("createRoadmap");
	const save = (body: { title?: string; status?: PlanStatus }) =>
		settled(update.mutateAsync({ params: { ref: roadmap.id }, body }));
	// `/roadmaps#<id>` (a promoted idea's link) scrolls here once the row exists.
	const linked = useLocation().hash === `#${roadmap.id}`;
	const scrollTo = useCallback((row: HTMLElement | null) => {
		row?.scrollIntoView({ block: "center" });
	}, []);
	return (
		<div className="min-w-0 flex-1 space-y-1">
			<div
				ref={linked ? scrollTo : undefined}
				className={`flex flex-wrap items-center gap-2 ${linked ? "rounded bg-base-200" : ""}`}
			>
				<span className="font-mono text-xs opacity-60">{roadmap.id}</span>
				<InlineText
					label={`${roadmap.id} title`}
					className="font-semibold"
					value={roadmap.title}
					onSave={(title) => save({ title })}
				/>
				<StatusSelect
					statuses={PLAN_STATUSES}
					className="select-xs w-28"
					label={`${roadmap.id} status`}
					value={roadmap.status}
					onChange={(status) => save({ status })}
				/>
				<ProjectSelect
					className="select-xs w-28"
					label={`${roadmap.id} project`}
					disabled={pending}
					value={roadmap.project}
					onChange={(project) => move(roadmap.id, project)}
				/>
				<ProgressBar counts={roadmap.ticket_counts} />
				<FromIdea id={roadmap.idea} />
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
							settled(
								createFeature.mutateAsync({
									body: { title, roadmap: roadmap.id },
								}),
							)
						}
					/>
					<AddForm
						label={`New roadmap under ${roadmap.id}`}
						onAdd={(title) =>
							settled(
								createRoadmap.mutateAsync({
									body: { title, parent: roadmap.id },
								}),
							)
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
	const project = useMoveItem("updateFeature");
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
							statuses={PLAN_STATUSES}
							className="select-xs w-28"
							label={`${f.id} status`}
							value={f.status}
							onChange={(status) =>
								update.mutate({ params: { ref: f.id }, body: { status } })
							}
						/>
						<ProjectSelect
							className="select-xs w-28"
							label={`${f.id} project`}
							disabled={project.pending}
							value={f.project}
							onChange={(key) => project.move(f.id, key)}
						/>
						<ProgressBar counts={f.ticket_counts} />
					</div>
				)}
			/>
		</div>
	);
}
