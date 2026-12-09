import { useState } from "react";
import { NavLink, Outlet, useNavigate } from "react-router";
import { CreateDialog } from "../create/CreateDialog.js";
import { useLiveUpdates } from "../live/useLiveUpdates.js";
import { QUERY_INPUT_ATTR } from "../query/QueryBar.js";
import { HelpOverlay } from "../shortcuts/HelpOverlay.js";
import { selectTab } from "../shortcuts/tabs.js";
import { useShortcuts } from "../shortcuts/useShortcuts.js";
import { ConnectionIndicator } from "./ConnectionIndicator.js";

/** Header (project switcher and view tabs are placeholders until their tickets land) over the current page; owns the global shortcuts. */
export function Layout() {
	const live = useLiveUpdates();
	const navigate = useNavigate();
	const [creating, setCreating] = useState(false);
	const [help, setHelp] = useState(false);
	useShortcuts({
		navigate: (to) => void navigate(to),
		openCreate: () => setCreating(true),
		focusQuery: () =>
			document.querySelector<HTMLElement>(`[${QUERY_INPUT_ATTR}]`)?.focus(),
		selectTab,
		toggleHelp: () => setHelp((h) => !h),
	});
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
				<button
					type="button"
					className="btn btn-primary btn-sm"
					title="Create a ticket (c)"
					onClick={() => setCreating(true)}
				>
					Create
				</button>
				<ConnectionIndicator status={live} />
			</header>
			<main className="flex-1 p-3">
				<Outlet />
			</main>
			{creating && <CreateDialog onClose={() => setCreating(false)} />}
			{help && <HelpOverlay onClose={() => setHelp(false)} />}
		</div>
	);
}
