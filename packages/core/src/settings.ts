import type { Db } from "./db.js";

/** Keys of `ui_setting`; mirrored by the contract's settings schema (parity-tested). */
export const UI_SETTING_KEYS = ["theme"] as const;
export type UiSettingKey = (typeof UI_SETTING_KEYS)[number];

/** Every UI setting; `null` when never set. */
export type UiSettings = Record<UiSettingKey, string | null>;

/** `null` clears a setting; `undefined` leaves it unchanged. */
export type UpdateUiSettings = Partial<Record<UiSettingKey, string | null>>;

/**
 * Web UI settings shared by every browser. Values are opaque strings here; the
 * API validates them (e.g. the theme against the daisyUI list) before storing.
 */
export class SettingsManager {
	constructor(private readonly db: Db) {}

	get(): UiSettings {
		const rows = this.db.prepare("SELECT key, value FROM ui_setting").all() as {
			key: string;
			value: string;
		}[];
		const stored = new Map(rows.map((row) => [row.key, row.value]));
		return Object.fromEntries(
			UI_SETTING_KEYS.map((key) => [key, stored.get(key) ?? null]),
		) as UiSettings;
	}

	update(changes: UpdateUiSettings): UiSettings {
		const upsert = this.db.prepare(
			`INSERT INTO ui_setting (key, value) VALUES (?, ?)
			 ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
		);
		const remove = this.db.prepare("DELETE FROM ui_setting WHERE key = ?");
		this.db.transaction(() => {
			for (const key of UI_SETTING_KEYS) {
				const value = changes[key];
				if (value === null) remove.run(key);
				else if (value !== undefined) upsert.run(key, value);
			}
		})();
		return this.get();
	}
}
