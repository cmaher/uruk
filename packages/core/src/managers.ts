import { ActivityManager } from "./activities.js";
import { BrainIndexManager } from "./brain-index.js";
import { BrainLinkManager } from "./brain-links.js";
import { BrainManager } from "./brains.js";
import type { Db } from "./db.js";
import { DreamRunManager } from "./dream-runs.js";
import { GraphManager } from "./graph.js";
import { ImportManager } from "./import/ur.js";
import { MetaManager } from "./meta.js";
import { FeatureManager } from "./planning/features.js";
import { RoadmapManager } from "./planning/roadmaps.js";
import { ProjectManager } from "./projects.js";
import { ReadyManager } from "./ready.js";
import { RepoManager } from "./repos.js";
import { SettingsManager } from "./settings.js";
import { TicketManager } from "./tickets/manager.js";
import { ViewManager } from "./views.js";

export interface Managers {
	brains: BrainManager;
	brainIndex: BrainIndexManager;
	brainLinks: BrainLinkManager;
	dreamRuns: DreamRunManager;
	projects: ProjectManager;
	repos: RepoManager;
	tickets: TicketManager;
	graph: GraphManager;
	meta: MetaManager;
	activities: ActivityManager;
	ready: ReadyManager;
	features: FeatureManager;
	roadmaps: RoadmapManager;
	importer: ImportManager;
	views: ViewManager;
	settings: SettingsManager;
}

/** The composition root: wires every manager over one DB handle. */
export function createManagers(db: Db): Managers {
	const brains = new BrainManager(db);
	const projects = new ProjectManager(db, brains);
	const repos = new RepoManager(db, projects);
	const tickets = new TicketManager(db, projects, repos);
	const roadmaps = new RoadmapManager(db);
	const brainLinks = new BrainLinkManager(db, brains);
	const settings = new SettingsManager(db);
	return {
		brains,
		brainIndex: new BrainIndexManager(db, brains, projects),
		brainLinks,
		dreamRuns: new DreamRunManager(db, brains, brainLinks),
		projects,
		repos,
		tickets,
		graph: new GraphManager(db, tickets),
		meta: new MetaManager(db, tickets),
		activities: new ActivityManager(db, tickets),
		ready: new ReadyManager(db, tickets),
		features: new FeatureManager(db, roadmaps),
		roadmaps,
		importer: new ImportManager(db, projects, tickets),
		views: new ViewManager(db, settings),
		settings,
	};
}
