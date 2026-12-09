import { createSlot } from "./slot.js";

/** The ticket table's keyboard cursor; registered while a table is mounted. */
export interface RowNavigator {
	move: (delta: number) => void;
	open: () => void;
}

const rows = createSlot<RowNavigator>();

/** `j`/`k` move the table cursor; nothing happens without a table. */
export function moveRow(delta: number): void {
	rows.current()?.move(delta);
}

/** `Enter` opens the cursor row. */
export function openRow(): void {
	rows.current()?.open();
}

export const useRowNavigator = rows.useSlot;
