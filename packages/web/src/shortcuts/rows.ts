import { useEffect } from "react";

/** The ticket table's keyboard cursor; registered while a table is mounted. */
export interface RowNavigator {
	move: (delta: number) => void;
	open: () => void;
}

let navigator: RowNavigator | null = null;

/** `j`/`k` move the table cursor; nothing happens without a table. */
export function moveRow(delta: number): void {
	navigator?.move(delta);
}

/** `Enter` opens the cursor row. */
export function openRow(): void {
	navigator?.open();
}

export function useRowNavigator(nav: RowNavigator): void {
	useEffect(() => {
		navigator = nav;
		return () => {
			if (navigator === nav) navigator = null;
		};
	}, [nav]);
}
