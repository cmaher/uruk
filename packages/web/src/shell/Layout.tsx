import { NavLink, Outlet } from "react-router";
import { useLiveUpdates } from "../live/useLiveUpdates.js";
import { ConnectionIndicator } from "./ConnectionIndicator.js";

/** Header (project switcher, view tabs and Create are placeholders until their tickets land) over the current page. */
export function Layout() {
	const live = useLiveUpdates();
	return (
		<div className="flex min-h-screen flex-col">
			<header className="navbar min-h-0 gap-2 border-b border-base-300 bg-base-200 px-3 py-1">
				<NavLink to="/" className="font-bold">
					uruk
				</NavLink>
				<select className="select select-sm w-36" disabled aria-label="project">
					<option>All projects</option>
				</select>
				<div role="tablist" className="tabs tabs-box tabs-sm flex-1">
					<button type="button" role="tab" className="tab tab-active">
						Tickets
					</button>
				</div>
				<NavLink to="/roadmaps" className="btn btn-ghost btn-sm">
					Roadmaps
				</NavLink>
				<NavLink to="/projects" className="btn btn-ghost btn-sm">
					Projects
				</NavLink>
				<button type="button" className="btn btn-primary btn-sm" disabled>
					Create
				</button>
				<ConnectionIndicator status={live} />
			</header>
			<main className="flex-1 p-3">
				<Outlet />
			</main>
		</div>
	);
}
