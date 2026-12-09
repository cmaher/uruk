import { useApiQuery } from "../api/queries.js";
import { ProjectOptions } from "../projects/label.js";
import { useCurrentView } from "./TabStrip.js";
import {
	projectOf,
	savedWorking,
	setWorking,
	useWorkingStates,
	useWorkingStore,
	withProject,
} from "./working.js";

/**
 * Header project switcher: rewrites the current tab's `project:` term
 * ("All" removes it). Shows the tab's project when its query names exactly
 * one; disabled off a view page.
 */
export function ProjectSwitcher() {
	const projects = useApiQuery("listProjects");
	const views = useApiQuery("listViews");
	const view = useCurrentView(views.data);
	const store = useWorkingStore();
	const states = useWorkingStates();
	const working = view ? (states.get(view.id) ?? savedWorking(view)) : null;
	const current = working ? projectOf(working.query) : null;
	return (
		<select
			className="select select-sm w-44"
			aria-label="project"
			disabled={!view || !working}
			value={current ?? ""}
			onChange={(e) => {
				if (!view || !working) return;
				setWorking(store, view, {
					...working,
					query: withProject(working.query, e.target.value || null),
				});
			}}
		>
			<option value="">All projects</option>
			{current && !projects.data?.some((p) => p.key === current) && (
				<option value={current}>{current}</option>
			)}
			<ProjectOptions projects={projects.data} keep={current} />
		</select>
	);
}
