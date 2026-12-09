import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Link, useParams } from "react-router";
import { useApiQuery } from "../api/queries.js";

/** Loading spinner, nothing on error (the error is toasted), else the content. */
function Loaded<T>({
	query,
	children,
}: {
	query: UseQueryResult<T>;
	children: (data: T) => ReactNode;
}) {
	if (query.isPending) return <span className="loading loading-dots" />;
	if (query.isError) return null;
	return <>{children(query.data)}</>;
}

function useParam(name: string): string {
	const value = useParams()[name];
	if (value === undefined) throw new Error(`route has no :${name}`);
	return value;
}

export function ViewPage() {
	const viewId = useParam("viewId");
	const tickets = useApiQuery("listTickets", {});
	return (
		<section>
			<h1 className="mb-2 text-lg font-semibold">View {viewId}</h1>
			<Loaded query={tickets}>
				{(data) => (
					<table className="table table-sm">
						<tbody>
							{data.map((t) => (
								<tr key={t.id} className="hover">
									<td className="font-mono">
										<Link to={`/t/${t.id}`}>{t.id}</Link>
									</td>
									<td>{t.title}</td>
									<td>
										<span className="badge badge-sm">{t.status}</span>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				)}
			</Loaded>
		</section>
	);
}

export function TicketPage() {
	const ref = useParam("ticketId");
	const ticket = useApiQuery("getTicket", { params: { ref } });
	return (
		<Loaded query={ticket}>
			{(t) => (
				<article className="space-y-2">
					<h1 className="text-lg font-semibold">
						<span className="font-mono opacity-60">{t.id}</span> {t.title}
					</h1>
					<div className="flex gap-1">
						<span className="badge">{t.status}</span>
						<span className="badge">{t.type}</span>
						<span className="badge">P{t.priority}</span>
					</div>
					<pre className="whitespace-pre-wrap text-sm">{t.body}</pre>
				</article>
			)}
		</Loaded>
	);
}

export function RoadmapsPage() {
	const roadmaps = useApiQuery("listRoadmaps", {});
	return (
		<section>
			<h1 className="mb-2 text-lg font-semibold">Roadmaps</h1>
			<Loaded query={roadmaps}>
				{(data) => (
					<ul className="list">
						{data.map((r) => (
							<li key={r.id} className="list-row">
								<span className="font-mono">{r.id}</span> {r.title}
							</li>
						))}
					</ul>
				)}
			</Loaded>
		</section>
	);
}

export function FeaturePage() {
	const ref = useParam("id");
	const feature = useApiQuery("getFeature", { params: { ref } });
	return (
		<Loaded query={feature}>
			{(f) => (
				<h1 className="text-lg font-semibold">
					<span className="font-mono opacity-60">{f.id}</span> {f.title}{" "}
					<span className="badge">{f.status}</span>
				</h1>
			)}
		</Loaded>
	);
}

export function ProjectsPage() {
	const projects = useApiQuery("listProjects");
	return (
		<section>
			<h1 className="mb-2 text-lg font-semibold">Projects</h1>
			<Loaded query={projects}>
				{(data) => (
					<table className="table table-sm">
						<tbody>
							{data.map((p) => (
								<tr key={p.key}>
									<td className="font-mono">{p.key}</td>
									<td>{p.name}</td>
									<td className="opacity-60">{p.root_dir}</td>
								</tr>
							))}
						</tbody>
					</table>
				)}
			</Loaded>
		</section>
	);
}

export function LoginHelpPage() {
	return (
		<div className="hero min-h-screen">
			<div className="hero-content text-center">
				<div className="max-w-md space-y-3">
					<h1 className="text-2xl font-bold">Not signed in</h1>
					<p>
						Run <code className="kbd">uruk web</code> on the machine running
						uruk-server and open the login link it prints.
					</p>
				</div>
			</div>
		</div>
	);
}
