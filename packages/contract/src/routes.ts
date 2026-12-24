import type { z } from "zod";
import {
	agentSessionListResponse,
	agentSessionSchema,
	agentWorkerSchema,
	claimTicketRequest,
	heartbeatResponse,
	inboxQuery,
	inboxResponse,
	listSessionsQuery,
	listStreamsQuery,
	listWorkersQuery,
	registerSessionRequest,
	releaseTicketRequest,
	releaseTicketResponse,
	sendMessageRequest,
	sendMessageResponse,
	startWorkerRequest,
	streamsResponse,
	workerListResponse,
} from "./agents.js";
import {
	brainListResponse,
	brainSchema,
	brainSearchResponse,
	createBrainRequest,
	reindexBrainsRequest,
	reindexBrainsResponse,
	resolveBrainQuery,
	resolveBrainResponse,
	searchBrainsQuery,
	updateBrainRequest,
} from "./brains.js";
import {
	brainLinksResponse,
	dreamRunSchema,
	dreamRunsResponse,
	finishDreamRunRequest,
	startDreamRunRequest,
} from "./dream.js";
import { healthResponse } from "./envelope.js";
import { changeEventSchema } from "./events.js";
import {
	createIdeaRequest,
	ideaListResponse,
	ideaSchema,
	listIdeasQuery,
	promoteIdeaRequest,
	updateIdeaRequest,
} from "./ideas.js";
import { importUrRequest, importUrResponse } from "./import.js";
import {
	createFeatureRequest,
	createRoadmapRequest,
	featureListResponse,
	featureSchema,
	listFeaturesQuery,
	listRoadmapsQuery,
	roadmapListResponse,
	roadmapSchema,
	updateFeatureRequest,
	updateRoadmapRequest,
} from "./planning.js";
import {
	createProjectRequest,
	createRepoRequest,
	projectDeletionSchema,
	projectListResponse,
	projectSchema,
	renameProjectRequest,
	repoListResponse,
	repoSchema,
	resolveCwdQuery,
	resolveCwdResponse,
	updateProjectRequest,
} from "./projects.js";
import {
	addQueueItemsRequest,
	addQueueItemsResponse,
	bindSessionQueueRequest,
	listQueueItemsQuery,
	queueItemListResponse,
	queueNameListResponse,
	queueNextResponse,
	rankQueueItemRequest,
} from "./queues.js";
import { uiSettingsSchema, updateUiSettingsRequest } from "./settings.js";
import {
	activityListResponse,
	activitySchema,
	addActivityRequest,
	createTicketRequest,
	listActivitiesQuery,
	listTicketsQuery,
	moveTicketRequest,
	moveTicketResponse,
	queryTicketsQuery,
	rankRequest,
	setMetaRequest,
	ticketDetailSchema,
	ticketListResponse,
	ticketQueryResponse,
	updateTicketRequest,
} from "./tickets.js";
import {
	createViewRequest,
	updateViewRequest,
	viewListResponse,
	viewSchema,
} from "./views.js";

export type HttpMethod = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

/**
 * One API operation. `path` uses `:param` placeholders (Hono syntax); `body` and
 * `query` validate the request and `response` the `data` of the success envelope.
 */
export interface Route {
	method: HttpMethod;
	path: string;
	query?: z.ZodType;
	body?: z.ZodType;
	/** Request body encoding; `application/json` when absent. */
	contentType?: "application/json" | "application/x-ndjson";
	/**
	 * Response encoding; `application/json` (the `{data}` envelope) when absent.
	 * For `text/event-stream`, `response` validates each event's `data:` JSON.
	 */
	responseType?: "application/json" | "text/event-stream";
	response: z.ZodType;
}

export const routes = {
	health: {
		method: "GET",
		path: "/api/health",
		response: healthResponse,
	},

	/** Live updates: unnamed `data:` messages, `:` heartbeat comments. */
	events: {
		method: "GET",
		path: "/api/events",
		responseType: "text/event-stream",
		response: changeEventSchema,
	},

	getSettings: {
		method: "GET",
		path: "/api/settings",
		response: uiSettingsSchema,
	},
	updateSettings: {
		method: "PATCH",
		path: "/api/settings",
		body: updateUiSettingsRequest,
		response: uiSettingsSchema,
	},

	listViews: {
		method: "GET",
		path: "/api/views",
		response: viewListResponse,
	},
	createView: {
		method: "POST",
		path: "/api/views",
		body: createViewRequest,
		response: viewSchema,
	},
	/** By `V-<n>` or exact name. */
	getView: {
		method: "GET",
		path: "/api/views/:ref",
		response: viewSchema,
	},
	updateView: {
		method: "PATCH",
		path: "/api/views/:ref",
		body: updateViewRequest,
		response: viewSchema,
	},
	/** Returns the deleted view. */
	deleteView: {
		method: "DELETE",
		path: "/api/views/:ref",
		response: viewSchema,
	},
	rankView: {
		method: "POST",
		path: "/api/views/:ref/rank",
		body: rankRequest,
		response: viewSchema,
	},

	/** Queues with items, with their visible counts (all closed: 0). */
	listQueues: {
		method: "GET",
		path: "/api/queues",
		response: queueNameListResponse,
	},
	/** `:name` is a queue name or a session name (that session's queue). */
	listQueueItems: {
		method: "GET",
		path: "/api/queues/:name",
		query: listQueueItemsQuery,
		response: queueItemListResponse,
	},
	/** Returns the added items and the sessions to wake. */
	addQueueItems: {
		method: "POST",
		path: "/api/queues/:name/items",
		body: addQueueItemsRequest,
		response: addQueueItemsResponse,
	},
	/** Returns the queue's remaining items. */
	removeQueueItem: {
		method: "DELETE",
		path: "/api/queues/:name/items/:ref",
		response: queueItemListResponse,
	},
	/** Returns the queue's items. */
	rankQueueItem: {
		method: "POST",
		path: "/api/queues/:name/items/:ref/rank",
		body: rankQueueItemRequest,
		response: queueItemListResponse,
	},
	/** Read-only: nothing is claimed. */
	queueNext: {
		method: "GET",
		path: "/api/queues/:name/next",
		response: queueNextResponse,
	},

	listProjects: {
		method: "GET",
		path: "/api/projects",
		response: projectListResponse,
	},
	createProject: {
		method: "POST",
		path: "/api/projects",
		body: createProjectRequest,
		response: projectSchema,
	},
	getProject: {
		method: "GET",
		path: "/api/projects/:key",
		response: projectSchema,
	},
	updateProject: {
		method: "PATCH",
		path: "/api/projects/:key",
		body: updateProjectRequest,
		response: projectSchema,
	},
	/** Counts what deleteProject would remove; invalid_argument for an active project. */
	projectDeletion: {
		method: "GET",
		path: "/api/projects/:key/deletion",
		response: projectDeletionSchema,
	},
	/** Only an archived project; removes it and its tickets for good. */
	deleteProject: {
		method: "DELETE",
		path: "/api/projects/:key",
		response: projectDeletionSchema,
	},
	renameProject: {
		method: "POST",
		path: "/api/projects/:key/rename",
		body: renameProjectRequest,
		response: projectSchema,
	},
	resolveCwd: {
		method: "GET",
		path: "/api/resolve",
		query: resolveCwdQuery,
		response: resolveCwdResponse,
	},
	listRepos: {
		method: "GET",
		path: "/api/projects/:key/repos",
		response: repoListResponse,
	},
	createRepo: {
		method: "POST",
		path: "/api/projects/:key/repos",
		body: createRepoRequest,
		response: repoSchema,
	},
	deleteRepo: {
		method: "DELETE",
		path: "/api/projects/:key/repos/:name",
		response: repoSchema,
	},

	listBrains: {
		method: "GET",
		path: "/api/brains",
		response: brainListResponse,
	},
	createBrain: {
		method: "POST",
		path: "/api/brains",
		body: createBrainRequest,
		response: brainSchema,
	},
	getBrain: {
		method: "GET",
		path: "/api/brains/:name",
		response: brainSchema,
	},
	updateBrain: {
		method: "PATCH",
		path: "/api/brains/:name",
		body: updateBrainRequest,
		response: brainSchema,
	},
	deleteBrain: {
		method: "DELETE",
		path: "/api/brains/:name",
		response: brainSchema,
	},
	/** Cross-section connection candidates (the index is refreshed first when stale). */
	brainLinks: {
		method: "GET",
		path: "/api/brains/:name/links",
		response: brainLinksResponse,
	},
	listDreamRuns: {
		method: "GET",
		path: "/api/brains/:name/dream-runs",
		response: dreamRunsResponse,
	},
	startDreamRun: {
		method: "POST",
		path: "/api/brains/:name/dream-runs",
		body: startDreamRunRequest,
		response: dreamRunSchema,
	},
	/** Finishes the brain's newest unfinished run. */
	finishDreamRun: {
		method: "POST",
		path: "/api/brains/:name/dream-runs/finish",
		body: finishDreamRunRequest,
		response: dreamRunSchema,
	},
	/** Not under `/brains/` so it never collides with a brain named `resolve`. */
	resolveBrain: {
		method: "GET",
		path: "/api/brain-resolve",
		query: resolveBrainQuery,
		response: resolveBrainResponse,
	},
	/** Under `/brain-docs` so they never collide with a brain named like the action. */
	reindexBrains: {
		method: "POST",
		path: "/api/brain-docs/reindex",
		body: reindexBrainsRequest,
		response: reindexBrainsResponse,
	},
	searchBrains: {
		method: "GET",
		path: "/api/brain-docs",
		query: searchBrainsQuery,
		response: brainSearchResponse,
	},

	createTicket: {
		method: "POST",
		path: "/api/tickets",
		body: createTicketRequest,
		response: ticketDetailSchema,
	},
	listTickets: {
		method: "GET",
		path: "/api/tickets",
		query: listTicketsQuery,
		response: ticketListResponse,
	},
	/** Registered before `getTicket`, so `query` is never read as a ticket ref. */
	queryTickets: {
		method: "GET",
		path: "/api/tickets/query",
		query: queryTicketsQuery,
		response: ticketQueryResponse,
	},
	getTicket: {
		method: "GET",
		path: "/api/tickets/:ref",
		response: ticketDetailSchema,
	},
	updateTicket: {
		method: "PATCH",
		path: "/api/tickets/:ref",
		body: updateTicketRequest,
		response: ticketDetailSchema,
	},
	moveTicket: {
		method: "POST",
		path: "/api/tickets/:ref/move",
		body: moveTicketRequest,
		response: moveTicketResponse,
	},
	rankTicket: {
		method: "POST",
		path: "/api/tickets/:ref/rank",
		body: rankRequest,
		response: ticketDetailSchema,
	},
	setMeta: {
		method: "PUT",
		path: "/api/tickets/:ref/meta/:key",
		body: setMetaRequest,
		response: ticketDetailSchema,
	},
	deleteMeta: {
		method: "DELETE",
		path: "/api/tickets/:ref/meta/:key",
		response: ticketDetailSchema,
	},
	listActivities: {
		method: "GET",
		path: "/api/tickets/:ref/activities",
		query: listActivitiesQuery,
		response: activityListResponse,
	},
	addActivity: {
		method: "POST",
		path: "/api/tickets/:ref/activities",
		body: addActivityRequest,
		response: activitySchema,
	},
	addBlock: {
		method: "POST",
		path: "/api/tickets/:ref/blocks/:blockerRef",
		response: ticketDetailSchema,
	},
	removeBlock: {
		method: "DELETE",
		path: "/api/tickets/:ref/blocks/:blockerRef",
		response: ticketDetailSchema,
	},
	addLink: {
		method: "POST",
		path: "/api/tickets/:ref/links/:otherRef",
		response: ticketDetailSchema,
	},
	removeLink: {
		method: "DELETE",
		path: "/api/tickets/:ref/links/:otherRef",
		response: ticketDetailSchema,
	},
	/** Gives the ticket to the session (`conflict` when a live session holds it, unless `force`). */
	claimTicket: {
		method: "POST",
		path: "/api/tickets/:ref/claim",
		body: claimTicketRequest,
		response: ticketDetailSchema,
	},
	/** Releases the session's claim (a no-op when unheld); `conflict` when another session holds it. */
	releaseTicket: {
		method: "POST",
		path: "/api/tickets/:ref/release",
		body: releaseTicketRequest,
		response: releaseTicketResponse,
	},
	readyTickets: {
		method: "GET",
		path: "/api/tickets/:ref/ready",
		response: ticketListResponse,
	},

	listFeatures: {
		method: "GET",
		path: "/api/features",
		query: listFeaturesQuery,
		response: featureListResponse,
	},
	createFeature: {
		method: "POST",
		path: "/api/features",
		body: createFeatureRequest,
		response: featureSchema,
	},
	getFeature: {
		method: "GET",
		path: "/api/features/:ref",
		response: featureSchema,
	},
	updateFeature: {
		method: "PATCH",
		path: "/api/features/:ref",
		body: updateFeatureRequest,
		response: featureSchema,
	},
	rankFeature: {
		method: "POST",
		path: "/api/features/:ref/rank",
		body: rankRequest,
		response: featureSchema,
	},

	listRoadmaps: {
		method: "GET",
		path: "/api/roadmaps",
		query: listRoadmapsQuery,
		response: roadmapListResponse,
	},
	createRoadmap: {
		method: "POST",
		path: "/api/roadmaps",
		body: createRoadmapRequest,
		response: roadmapSchema,
	},
	getRoadmap: {
		method: "GET",
		path: "/api/roadmaps/:ref",
		response: roadmapSchema,
	},
	updateRoadmap: {
		method: "PATCH",
		path: "/api/roadmaps/:ref",
		body: updateRoadmapRequest,
		response: roadmapSchema,
	},
	rankRoadmap: {
		method: "POST",
		path: "/api/roadmaps/:ref/rank",
		body: rankRequest,
		response: roadmapSchema,
	},

	/** Newest first; open ones unless `status` says otherwise. */
	listIdeas: {
		method: "GET",
		path: "/api/ideas",
		query: listIdeasQuery,
		response: ideaListResponse,
	},
	createIdea: {
		method: "POST",
		path: "/api/ideas",
		body: createIdeaRequest,
		response: ideaSchema,
	},
	getIdea: {
		method: "GET",
		path: "/api/ideas/:ref",
		response: ideaSchema,
	},
	updateIdea: {
		method: "PATCH",
		path: "/api/ideas/:ref",
		body: updateIdeaRequest,
		response: ideaSchema,
	},
	/** `conflict` unless it is open. */
	dropIdea: {
		method: "POST",
		path: "/api/ideas/:ref/drop",
		response: ideaSchema,
	},
	/** `conflict` unless it is dropped. */
	restoreIdea: {
		method: "POST",
		path: "/api/ideas/:ref/restore",
		response: ideaSchema,
	},
	/** Creates the feature or roadmap (the idea's `promoted_to`); `conflict` unless the idea is open. */
	promoteIdea: {
		method: "POST",
		path: "/api/ideas/:ref/promote",
		body: promoteIdeaRequest,
		response: ideaSchema,
	},

	/** Sessions not ended, oldest first; stale ones only with `all`. */
	listSessions: {
		method: "GET",
		path: "/api/agents/sessions",
		query: listSessionsQuery,
		response: agentSessionListResponse,
	},
	registerSession: {
		method: "POST",
		path: "/api/agents/sessions",
		body: registerSessionRequest,
		response: agentSessionSchema,
	},
	/** The session finished a turn: it waits at an empty prompt until its next heartbeat. */
	turnEndSession: {
		method: "POST",
		path: "/api/agents/sessions/:id/turn-end",
		response: agentSessionSchema,
	},
	heartbeatSession: {
		method: "POST",
		path: "/api/agents/sessions/:id/heartbeat",
		response: heartbeatResponse,
	},
	/** Binds the session to a queue, or unbinds it (`queue: null`). */
	bindSessionQueue: {
		method: "POST",
		path: "/api/agents/sessions/:id/queue",
		body: bindSessionQueueRequest,
		response: agentSessionSchema,
	},
	/** Ends the session and releases its claims. */
	endSession: {
		method: "POST",
		path: "/api/agents/sessions/:id/end",
		response: agentSessionSchema,
	},
	/** Starts a worker in the session; one with the same name or agent id is attached to and revived. */
	startWorker: {
		method: "POST",
		path: "/api/agents/sessions/:id/workers",
		body: startWorkerRequest,
		response: agentWorkerSchema,
	},
	/** Marks the worker (name or agent id; made if unknown) and its session seen. Takes no mail. */
	beatWorker: {
		method: "POST",
		path: "/api/agents/sessions/:id/workers/:worker/beat",
		response: agentWorkerSchema,
	},
	/** Ends the worker (idempotent); its claims stay with the session, without a worker. */
	endWorker: {
		method: "POST",
		path: "/api/agents/sessions/:id/workers/:worker/end",
		response: agentWorkerSchema,
	},
	/** Live workers of live sessions, oldest first; `all` adds ended ones, `quiet` keeps quiet ones. */
	listWorkers: {
		method: "GET",
		path: "/api/agents/workers",
		query: listWorkersQuery,
		response: workerListResponse,
	},
	/** The session's unread mail, oldest first (not marked read); `all` adds what it was sent or read. */
	sessionInbox: {
		method: "GET",
		path: "/api/agents/sessions/:id/inbox",
		query: inboxQuery,
		response: inboxResponse,
	},
	/** Sends mail to a session or a ticket's holder. */
	sendMessage: {
		method: "POST",
		path: "/api/agents/messages",
		body: sendMessageRequest,
		response: sendMessageResponse,
	},
	/** Work streams in flight and the idle sessions. */
	listStreams: {
		method: "GET",
		path: "/api/streams",
		query: listStreamsQuery,
		response: streamsResponse,
	},

	importUr: {
		method: "POST",
		path: "/api/import/ur",
		body: importUrRequest,
		contentType: "application/x-ndjson",
		response: importUrResponse,
	},
} as const satisfies Record<string, Route>;

/** Fills `:param` placeholders, URI-encoding each value; throws on a missing param. */
export function buildPath(
	path: string,
	params: Readonly<Record<string, string>> = {},
): string {
	return path.replace(/:([A-Za-z]+)/g, (_, name: string) => {
		const value = params[name];
		if (value === undefined)
			throw new Error(`missing path param :${name} for ${path}`);
		return encodeURIComponent(value);
	});
}

/** A route's query object, as callers write it (before zod parsing). */
export type QueryOf<R extends Route> = R extends {
	query: infer Q extends z.ZodType;
}
	? z.input<Q>
	: never;
/** A route's request body, as callers write it (before zod parsing). */
export type BodyOf<R extends Route> = R extends {
	body: infer B extends z.ZodType;
}
	? z.input<B>
	: never;

/** What a client passes to call `route`: path params, query and body. */
export interface CallInput<R extends Route> {
	params?: Record<string, string>;
	query?: QueryOf<R>;
	body?: BodyOf<R>;
}

/**
 * The request path for `route`: `buildPath` plus `?k=v&…` from the query's
 * defined entries (lists are already comma-joined strings).
 */
export function routeUrl<R extends Route>(
	route: R,
	input: Pick<CallInput<R>, "params" | "query"> = {},
): string {
	const path = buildPath(route.path, input.params);
	const query = input.query as Record<string, unknown> | undefined;
	if (typeof query !== "object" || query === null) return path;
	const params = new URLSearchParams();
	for (const [key, value] of Object.entries(query)) {
		if (value !== undefined) params.set(key, String(value));
	}
	const text = params.toString();
	return text ? `${path}?${text}` : path;
}
