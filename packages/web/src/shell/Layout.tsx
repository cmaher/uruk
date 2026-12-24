import { useState } from "react";
import { NavLink, Outlet, useNavigate } from "react-router";
import { CreateDialog } from "../create/CreateDialog.js";
import { useLiveUpdates } from "../live/useLiveUpdates.js";
import { QUERY_INPUT_ATTR } from "../query/QueryBar.js";
import { HelpOverlay } from "../shortcuts/HelpOverlay.js";
import { moveRow, openRow } from "../shortcuts/rows.js";
import { selectTab } from "../shortcuts/tabs.js";
import { useShortcuts } from "../shortcuts/useShortcuts.js";
import { ThemePicker } from "../theme/ThemePicker.js";
import { ProjectSwitcher } from "../views/ProjectSwitcher.js";
import { TabStrip } from "../views/TabStrip.js";
import { WorkingContext, WorkingStore } from "../views/working.js";
import { ConnectionIndicator } from "./ConnectionIndicator.js";

/**
 * Header (project switcher, view tabs, theme) over the current page; owns
 * the global shortcuts and the tabs' working states.
 */
export function Layout() {
	const [working] = useState(() => new WorkingStore());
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
		moveRow,
		openRow,
		toggleHelp: () => setHelp((h) => !h),
	});
	return (
		<WorkingContext value={working}>
			<div className="flex min-h-screen flex-col">
				<header className="navbar min-h-0 gap-2 border-b border-base-300 bg-base-200 px-3 py-1">
					<NavLink to="/" className="font-bold">
						uruk
					</NavLink>
					<ProjectSwitcher />
					<TabStrip />
					<NavLink to="/roadmaps" className="btn btn-ghost btn-sm">
						Roadmaps
					</NavLink>
					<NavLink to="/ideas" className="btn btn-ghost btn-sm">
						Ideas
					</NavLink>
					<NavLink to="/queue" className="btn btn-ghost btn-sm">
						Queue
					</NavLink>
					<NavLink to="/streams" className="btn btn-ghost btn-sm">
						Streams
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
					<ThemePicker />
					<ConnectionIndicator status={live} />
				</header>
				<main className="flex-1 p-3">
					<Outlet />
				</main>
				{creating && <CreateDialog onClose={() => setCreating(false)} />}
				{help && <HelpOverlay onClose={() => setHelp(false)} />}
			</div>
		</WorkingContext>
	);
}
