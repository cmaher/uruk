import type { Db } from "./db.js";
import { UrukError } from "./errors.js";
import type { TicketManager } from "./tickets/manager.js";

/** Free-form string key/value pairs on a ticket. */
export class MetaManager {
	constructor(
		private readonly db: Db,
		private readonly tickets: TicketManager,
	) {}

	/** Sets (or replaces) `key` on the ticket. */
	set(ref: string, key: string, value: string): void {
		if (key.length === 0) {
			throw new UrukError("invalid_argument", "meta key must not be empty");
		}
		this.db
			.prepare(
				`INSERT INTO meta (ticket_id, key, value) VALUES (?, ?, ?)
				 ON CONFLICT (ticket_id, key) DO UPDATE SET value = excluded.value`,
			)
			.run(this.tickets.resolve(ref), key, value);
	}

	delete(ref: string, key: string): void {
		const result = this.db
			.prepare("DELETE FROM meta WHERE ticket_id = ? AND key = ?")
			.run(this.tickets.resolve(ref), key);
		if (result.changes === 0) {
			throw new UrukError("not_found", `ticket ${ref} has no meta key ${key}`);
		}
	}
}
