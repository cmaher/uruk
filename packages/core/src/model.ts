import { UrukError } from "./errors.js";

export const TICKET_TYPES = ["task", "design", "reminder"] as const;
export type TicketType = (typeof TICKET_TYPES)[number];

const TICKET_TYPE_ALIASES: Readonly<Record<string, TicketType>> = {
	task: "task",
	code: "task",
	epic: "task",
	t: "task",
	c: "task",
	design: "design",
	d: "design",
	reminder: "reminder",
	r: "reminder",
};

/** Maps a ticket type or one of its aliases to the canonical type. */
export function normalizeTicketType(value: string): TicketType {
	const type = Object.hasOwn(TICKET_TYPE_ALIASES, value)
		? TICKET_TYPE_ALIASES[value]
		: undefined;
	if (type === undefined) {
		throw new UrukError(
			"invalid_argument",
			`unknown ticket type: ${value} (expected one of ${Object.keys(TICKET_TYPE_ALIASES).join(", ")})`,
		);
	}
	return type;
}

export const TICKET_STATUSES = [
	"open",
	"in_progress",
	"in_review",
	"to_verify",
	"closed",
] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

/** Checks that `value` is a ticket status. */
export function parseTicketStatus(value: string): TicketStatus {
	if (!(TICKET_STATUSES as readonly string[]).includes(value)) {
		throw new UrukError(
			"invalid_argument",
			`unknown ticket status: ${value} (expected one of ${TICKET_STATUSES.join(", ")})`,
		);
	}
	return value as TicketStatus;
}

/** Agent harnesses whose sessions register with uruk. */
export const AGENT_HARNESSES = ["claude", "codex", "agy"] as const;
export type AgentHarness = (typeof AGENT_HARNESSES)[number];

/** Checks that `value` is an agent harness. */
export function parseHarness(value: string): AgentHarness {
	if (!(AGENT_HARNESSES as readonly string[]).includes(value)) {
		throw new UrukError(
			"invalid_argument",
			`unknown harness: ${value} (expected one of ${AGENT_HARNESSES.join(", ")})`,
		);
	}
	return value as AgentHarness;
}

/** Status of features and roadmaps. */
export const PLAN_STATUSES = [
	"backlog",
	"planned",
	"in_progress",
	"completed",
	"canceled",
] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];

/** Checks that `value` is a feature/roadmap status. */
export function parsePlanStatus(value: string): PlanStatus {
	if (!(PLAN_STATUSES as readonly string[]).includes(value)) {
		throw new UrukError(
			"invalid_argument",
			`unknown status: ${value} (expected one of ${PLAN_STATUSES.join(", ")})`,
		);
	}
	return value as PlanStatus;
}

export const IDEA_STATUSES = ["open", "promoted", "dropped"] as const;
export type IdeaStatus = (typeof IDEA_STATUSES)[number];

/** Checks that `value` is an idea status. */
export function parseIdeaStatus(value: string): IdeaStatus {
	if (!(IDEA_STATUSES as readonly string[]).includes(value)) {
		throw new UrukError(
			"invalid_argument",
			`unknown status: ${value} (expected one of ${IDEA_STATUSES.join(", ")})`,
		);
	}
	return value as IdeaStatus;
}

/** 0 = critical … 4 = backlog. */
export const PRIORITIES = [0, 1, 2, 3, 4] as const;
export type Priority = (typeof PRIORITIES)[number];
export const DEFAULT_PRIORITY: Priority = 2;

export const EDGE_KINDS = ["blocks", "relates_to"] as const;
export type EdgeKind = (typeof EDGE_KINDS)[number];

/** How a `uruk dream start` run ended (`uruk dream finish --outcome`). */
export const DREAM_OUTCOMES = ["ok", "failed", "abandoned"] as const;
export type DreamOutcome = (typeof DREAM_OUTCOMES)[number];

/**
 * Cross-section connection kinds `uruk dream links` reports: markdown links, the same ref cited
 * in several sections (computed by `@uruk/dream`, not core), ticket edges or parents across
 * projects, and docs or headings with the same normalized title.
 */
export const LINK_KINDS = ["markdown", "ref", "ticket", "duplicate"] as const;
export type LinkKind = (typeof LINK_KINDS)[number];

/** Rejects a blank title (`invalid_argument`). */
export function requireTitle(title: string): string {
	if (title.trim().length === 0) {
		throw new UrukError("invalid_argument", "title must not be empty");
	}
	return title;
}
