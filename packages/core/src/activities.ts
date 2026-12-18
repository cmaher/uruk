import type { Db } from "./db.js";
import { UrukError } from "./errors.js";
import { now } from "./paths.js";
import type { TicketManager } from "./tickets/manager.js";
import { selectActivities } from "./tickets/queries.js";
import type { Activity } from "./tickets/types.js";

export interface AddActivity {
	author: string;
	message: string;
	meta?: Record<string, string> | undefined;
}

/** Append-only timestamped notes on a ticket. */
export class ActivityManager {
	constructor(
		private readonly db: Db,
		private readonly tickets: TicketManager,
	) {}

	add(ref: string, input: AddActivity): Activity {
		if (input.author.length === 0 || input.message.length === 0) {
			throw new UrukError(
				"invalid_argument",
				"activity author and message must not be empty",
			);
		}
		const meta = input.meta ?? {};
		if (
			typeof meta !== "object" ||
			meta === null ||
			Array.isArray(meta) ||
			Object.values(meta).some((value) => typeof value !== "string")
		) {
			throw new UrukError(
				"invalid_argument",
				"activity meta must be an object of string values",
			);
		}
		const activity: Activity = {
			timestamp: now(),
			author: input.author,
			message: input.message,
			meta,
		};
		insertActivity(this.db, this.tickets.resolve(ref), activity);
		return activity;
	}

	/** Oldest first; only `author`'s when given. */
	list(ref: string, author?: string): Activity[] {
		return selectActivities(this.db, this.tickets.resolve(ref), author);
	}
}

/** Appends `activity` to the ticket with internal ID `ticketId`. */
export function insertActivity(
	db: Db,
	ticketId: number,
	activity: Activity,
): void {
	db.prepare(
		"INSERT INTO activity (ticket_id, timestamp, author, message, meta_json) VALUES (?, ?, ?, ?, ?)",
	).run(
		ticketId,
		activity.timestamp,
		activity.author,
		activity.message,
		JSON.stringify(activity.meta),
	);
}
