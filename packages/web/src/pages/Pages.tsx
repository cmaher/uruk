import { Link } from "react-router";
import { useApiQuery } from "../api/queries.js";
import { Loaded, useParam } from "../components/Loaded.js";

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
