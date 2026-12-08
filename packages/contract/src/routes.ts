import type { z } from "zod";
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
import { healthResponse } from "./envelope.js";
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
	activityListResponse,
	activitySchema,
	addActivityRequest,
	createTicketRequest,
	listActivitiesQuery,
	listTicketsQuery,
	moveTicketRequest,
	moveTicketResponse,
	rankRequest,
	setMetaRequest,
	ticketDetailSchema,
	ticketListResponse,
	updateTicketRequest,
} from "./tickets.js";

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
	contentType?: "application/json" | "text/plain";
	response: z.ZodType;
}

export const routes = {
	health: {
		method: "GET",
		path: "/health",
		response: healthResponse,
	},

	listProjects: {
		method: "GET",
		path: "/projects",
		response: projectListResponse,
	},
	createProject: {
		method: "POST",
		path: "/projects",
		body: createProjectRequest,
		response: projectSchema,
	},
	getProject: {
		method: "GET",
		path: "/projects/:key",
		response: projectSchema,
	},
	updateProject: {
		method: "PATCH",
		path: "/projects/:key",
		body: updateProjectRequest,
		response: projectSchema,
	},
	renameProject: {
		method: "POST",
		path: "/projects/:key/rename",
		body: renameProjectRequest,
		response: projectSchema,
	},
	resolveCwd: {
		method: "GET",
		path: "/resolve",
		query: resolveCwdQuery,
		response: resolveCwdResponse,
	},
	listRepos: {
		method: "GET",
		path: "/projects/:key/repos",
		response: repoListResponse,
	},
	createRepo: {
		method: "POST",
		path: "/projects/:key/repos",
		body: createRepoRequest,
		response: repoSchema,
	},
	deleteRepo: {
		method: "DELETE",
		path: "/projects/:key/repos/:name",
		response: repoSchema,
	},

	listBrains: {
		method: "GET",
		path: "/brains",
		response: brainListResponse,
	},
	createBrain: {
		method: "POST",
		path: "/brains",
		body: createBrainRequest,
		response: brainSchema,
	},
	getBrain: {
		method: "GET",
		path: "/brains/:name",
		response: brainSchema,
	},
	updateBrain: {
		method: "PATCH",
		path: "/brains/:name",
		body: updateBrainRequest,
		response: brainSchema,
	},
	deleteBrain: {
		method: "DELETE",
		path: "/brains/:name",
		response: brainSchema,
	},
	/** Not under `/brains/` so it never collides with a brain named `resolve`. */
	resolveBrain: {
		method: "GET",
		path: "/brain-resolve",
		query: resolveBrainQuery,
		response: resolveBrainResponse,
	},
	/** Under `/brain-docs` so they never collide with a brain named like the action. */
	reindexBrains: {
		method: "POST",
		path: "/brain-docs/reindex",
		body: reindexBrainsRequest,
		response: reindexBrainsResponse,
	},
	searchBrains: {
		method: "GET",
		path: "/brain-docs",
		query: searchBrainsQuery,
		response: brainSearchResponse,
	},

	createTicket: {
		method: "POST",
		path: "/tickets",
		body: createTicketRequest,
		response: ticketDetailSchema,
	},
	listTickets: {
		method: "GET",
		path: "/tickets",
		query: listTicketsQuery,
		response: ticketListResponse,
	},
	getTicket: {
		method: "GET",
		path: "/tickets/:ref",
		response: ticketDetailSchema,
	},
	updateTicket: {
		method: "PATCH",
		path: "/tickets/:ref",
		body: updateTicketRequest,
		response: ticketDetailSchema,
	},
	moveTicket: {
		method: "POST",
		path: "/tickets/:ref/move",
		body: moveTicketRequest,
		response: moveTicketResponse,
	},
	rankTicket: {
		method: "POST",
		path: "/tickets/:ref/rank",
		body: rankRequest,
		response: ticketDetailSchema,
	},
	setMeta: {
		method: "PUT",
		path: "/tickets/:ref/meta/:key",
		body: setMetaRequest,
		response: ticketDetailSchema,
	},
	deleteMeta: {
		method: "DELETE",
		path: "/tickets/:ref/meta/:key",
		response: ticketDetailSchema,
	},
	listActivities: {
		method: "GET",
		path: "/tickets/:ref/activities",
		query: listActivitiesQuery,
		response: activityListResponse,
	},
	addActivity: {
		method: "POST",
		path: "/tickets/:ref/activities",
		body: addActivityRequest,
		response: activitySchema,
	},
	addBlock: {
		method: "POST",
		path: "/tickets/:ref/blocks/:blockerRef",
		response: ticketDetailSchema,
	},
	removeBlock: {
		method: "DELETE",
		path: "/tickets/:ref/blocks/:blockerRef",
		response: ticketDetailSchema,
	},
	addLink: {
		method: "POST",
		path: "/tickets/:ref/links/:otherRef",
		response: ticketDetailSchema,
	},
	removeLink: {
		method: "DELETE",
		path: "/tickets/:ref/links/:otherRef",
		response: ticketDetailSchema,
	},
	readyTickets: {
		method: "GET",
		path: "/tickets/:ref/ready",
		response: ticketListResponse,
	},

	listFeatures: {
		method: "GET",
		path: "/features",
		query: listFeaturesQuery,
		response: featureListResponse,
	},
	createFeature: {
		method: "POST",
		path: "/features",
		body: createFeatureRequest,
		response: featureSchema,
	},
	getFeature: {
		method: "GET",
		path: "/features/:ref",
		response: featureSchema,
	},
	updateFeature: {
		method: "PATCH",
		path: "/features/:ref",
		body: updateFeatureRequest,
		response: featureSchema,
	},
	rankFeature: {
		method: "POST",
		path: "/features/:ref/rank",
		body: rankRequest,
		response: featureSchema,
	},

	listRoadmaps: {
		method: "GET",
		path: "/roadmaps",
		query: listRoadmapsQuery,
		response: roadmapListResponse,
	},
	createRoadmap: {
		method: "POST",
		path: "/roadmaps",
		body: createRoadmapRequest,
		response: roadmapSchema,
	},
	getRoadmap: {
		method: "GET",
		path: "/roadmaps/:ref",
		response: roadmapSchema,
	},
	updateRoadmap: {
		method: "PATCH",
		path: "/roadmaps/:ref",
		body: updateRoadmapRequest,
		response: roadmapSchema,
	},
	rankRoadmap: {
		method: "POST",
		path: "/roadmaps/:ref/rank",
		body: rankRequest,
		response: roadmapSchema,
	},

	importUr: {
		method: "POST",
		path: "/import/ur",
		body: importUrRequest,
		contentType: "text/plain",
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
