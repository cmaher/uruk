import {
	type Feature,
	PLAN_STATUSES,
	type TicketListItem,
	type updateFeatureRequest,
} from "@uruk/contract";
import { useEffect } from "react";
import { Link, useNavigate } from "react-router";
import type { z } from "zod";
import { settled, useApiMutation, useApiQuery } from "../api/queries.js";
import { InlineText } from "../components/InlineText.js";
import { Loaded, useParam } from "../components/Loaded.js";
import { ProjectSelect, StatusSelect } from "../components/selects.js";
import { Body } from "../ticket/Body.js";
import { ProgressBar } from "./ProgressBar.js";
import { useMoveItem } from "./project.js";

function byProject(tickets: readonly TicketListItem[]) {
	const groups = new Map<string, TicketListItem[]>();
	for (const t of tickets) {
		const group = groups.get(t.project) ?? [];
		group.push(t);
		groups.set(t.project, group);
	}
	return [...groups.entries()].sort(([a], [b]) => (a < b ? -1 : 1));
}

/**
 * `/features/:id`. A retired ID is fetched once, then replaced by
 * `/features/<current>`, as on the ticket page; a move lands here the same way.
 */
export function FeaturePage() {
	const ref = useParam("id");
	const feature = useApiQuery("getFeature", { params: { ref } });
	const navigate = useNavigate();
	const current = feature.data?.id;
	useEffect(() => {
		if (current && current !== ref) {
			void navigate(`/features/${current}`, { replace: true });
		}
	}, [current, ref, navigate]);
	return (
		<Loaded query={feature}>
			{(f) =>
				f.id === ref ? (
					<FeatureView feature={f} />
				) : (
					<span className="loading loading-dots" />
				)
			}
		</Loaded>
	);
}

/**
 * A feature's fields plus its tickets grouped by project, as a plain list
 * (the shared `TicketTable` pages one ungrouped query; a view with
 * `feature:<id>` gives the table form).
 */
function FeatureView({ feature: f }: { feature: Feature }) {
	const roadmaps = useApiQuery("listRoadmaps", {});
	const tickets = useApiQuery("listTickets", {
		query: { feature: f.id, all: "true" },
	});
	const update = useApiMutation("updateFeature");
	const { move, pending } = useMoveItem("updateFeature");
	const save = (body: z.input<typeof updateFeatureRequest>) =>
		settled(update.mutateAsync({ params: { ref: f.id }, body }));
	return (
		<article className="max-w-4xl space-y-3">
			<header className="flex flex-wrap items-center gap-2">
				<span className="font-mono opacity-60">{f.id}</span>
				<InlineText
					label="title"
					className="flex-1 text-lg font-semibold"
					value={f.title}
					onSave={(title) => save({ title })}
				/>
			</header>
			<div className="flex flex-wrap items-center gap-2">
				<StatusSelect
					statuses={PLAN_STATUSES}
					className="select-xs w-28"
					label="status"
					value={f.status}
					onChange={(status) => save({ status })}
				/>
				<ProjectSelect
					className="select-xs w-40"
					label="project"
					disabled={pending}
					value={f.project}
					onChange={(project) => move(f.id, project)}
				/>
				<select
					className="select select-xs w-72 max-w-full truncate"
					aria-label="roadmap"
					title={roadmapLabel(roadmaps.data?.find((r) => r.id === f.roadmap))}
					value={f.roadmap ?? ""}
					onChange={(e) => save({ roadmap: e.target.value || null })}
				>
					<option value="">no roadmap</option>
					{roadmaps.data?.map((r) => (
						<option key={r.id} value={r.id} title={roadmapLabel(r)}>
							{roadmapLabel(r)}
						</option>
					))}
				</select>
				<ProgressBar counts={f.ticket_counts} />
			</div>
			<Body body={f.body} onSave={(body) => save({ body })} />
			<Loaded query={tickets}>
				{(list) =>
					byProject(list).map(([project, group]) => (
						<section key={project}>
							<h2 className="text-sm font-semibold opacity-70">{project}</h2>
							<ul>
								{group.map((t) => (
									<li key={t.id} className="flex gap-2 text-sm">
										<Link className="link font-mono" to={`/t/${t.id}`}>
											{t.id}
										</Link>
										<span className="truncate">{t.title}</span>
										<span className="badge badge-xs">{t.status}</span>
									</li>
								))}
							</ul>
						</section>
					))
				}
			</Loaded>
		</article>
	);
}

function roadmapLabel(r: { id: string; title: string } | undefined): string {
	return r ? `${r.id} ${r.title}` : "no roadmap";
}
