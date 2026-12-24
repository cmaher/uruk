import type { AgentSession, Stream } from "@uruk/contract";
import { Link } from "react-router";
import { useApiQuery } from "../api/queries.js";
import { Holder } from "../components/Holder.js";
import { Loaded } from "../components/Loaded.js";
import { Mermaid } from "./Mermaid.js";

/** `/streams`: each work stream in flight as a graph, and the idle agents. */
export function StreamsPage() {
	const streams = useApiQuery("listStreams", {});
	return (
		<section className="space-y-3">
			<h1 className="text-lg font-semibold">Work streams</h1>
			<Loaded query={streams}>
				{({ streams, idle }) => (
					<>
						<IdleAgents idle={idle} />
						{streams.length === 0 ? (
							<p className="text-base-content/60">No work in flight</p>
						) : (
							streams.map((s) => <StreamCard key={s.root} stream={s} />)
						)}
					</>
				)}
			</Loaded>
		</section>
	);
}

function IdleAgents({ idle }: { idle: readonly AgentSession[] }) {
	if (idle.length === 0) return null;
	return (
		<ul aria-label="idle agents" className="flex flex-wrap items-center gap-1">
			<li className="text-sm text-base-content/60">Idle:</li>
			{idle.map((s) => (
				<li key={s.id} className="badge badge-ghost" title={s.cwd}>
					{s.name}
				</li>
			))}
		</ul>
	);
}

function StreamCard({ stream }: { stream: Stream }) {
	const root = stream.nodes.find((n) => n.id === stream.root);
	return (
		<article
			className="card card-border bg-base-100"
			aria-label={`stream ${stream.root}`}
		>
			<div className="card-body p-3">
				<h2 className="card-title text-base">
					<Link to={`/t/${stream.root}`} className="link link-hover">
						{stream.root}
					</Link>
					{root && <span className="font-normal">{root.title}</span>}
				</h2>
				<Mermaid text={stream.mermaid} label={`graph of ${stream.root}`} />
				<Holders nodes={stream.nodes} />
			</div>
		</article>
	);
}

/** Who holds each in-flight node (the graph itself carries no holders). */
function Holders({ nodes }: { nodes: Stream["nodes"] }) {
	const held = nodes.filter((n) => n.claim);
	if (held.length === 0) return null;
	return (
		<ul aria-label="holders" className="space-y-0.5 text-sm">
			{held.map((n) =>
				n.claim ? (
					<li key={n.id}>
						<Link to={`/t/${n.id}`} className="link link-hover font-mono">
							{n.id}
						</Link>{" "}
						<Holder claim={n.claim} />
					</li>
				) : null,
			)}
		</ul>
	);
}
