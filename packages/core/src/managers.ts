import { ActivityManager } from "./activities.js";
import { ClaimManager } from "./agents/claims.js";
import { MessageManager } from "./agents/messages.js";
import { type Clock, systemClock } from "./agents/presence.js";
import { AgentSessionManager } from "./agents/sessions.js";
import { StreamManager } from "./agents/streams.js";
import { WorkerManager } from "./agents/workers.js";
import { BrainIndexManager } from "./brain-index.js";
import { BrainLinkManager } from "./brain-links.js";
import { BrainManager } from "./brains.js";
import type { Db } from "./db.js";
import { DreamRunManager } from "./dream-runs.js";
import { GraphManager } from "./graph.js";
import { ImportManager } from "./import/ur.js";
import { MetaManager } from "./meta.js";
import { FeatureManager } from "./planning/features.js";
import { IdeaManager } from "./planning/ideas.js";
import { RoadmapManager } from "./planning/roadmaps.js";
import { ProjectManager } from "./projects.js";
import { QueueManager } from "./queues.js";
import { ReadyManager } from "./ready.js";
import { RepoManager } from "./repos.js";
import { SettingsManager } from "./settings.js";
import { TicketManager } from "./tickets/manager.js";
import { ViewManager } from "./views.js";

export interface Managers {
	sessions: AgentSessionManager;
	workers: WorkerManager;
	claims: ClaimManager;
	messages: MessageManager;
	streams: StreamManager;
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
	ideas: IdeaManager;
	importer: ImportManager;
	queues: QueueManager;
	views: ViewManager;
	settings: SettingsManager;
}

/** The composition root: wires every manager over one DB handle and clock. */
export function createManagers(db: Db, clock: Clock = systemClock): Managers {
	const brains = new BrainManager(db);
	const projects = new ProjectManager(db, brains);
	const repos = new RepoManager(db, projects);
	const sessions = new AgentSessionManager(db, projects, repos, clock);
	const messages = new MessageManager(db, sessions, clock);
	const workers = new WorkerManager(db, sessions, clock);
	const claims = new ClaimManager(db, sessions, messages, workers, clock);
	const tickets = new TicketManager(db, projects, repos, claims, clock);
	const roadmaps = new RoadmapManager(db, projects);
	const features = new FeatureManager(db, projects, roadmaps);
	const brainLinks = new BrainLinkManager(db, brains);
	const settings = new SettingsManager(db);
	return {
		sessions,
		workers,
		claims,
		messages,
		streams: new StreamManager(db, projects, sessions, clock),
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
		ready: new ReadyManager(db, tickets, clock),
		features,
		roadmaps,
		ideas: new IdeaManager(db, projects, features, roadmaps),
		importer: new ImportManager(db, projects, tickets),
		queues: new QueueManager(db, tickets, sessions, messages, clock),
		views: new ViewManager(db, settings),
		settings,
	};
}
