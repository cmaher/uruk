import { DAISYUI_THEMES } from "@uruk/contract";
import { useEffect, useState } from "react";
import { useApiMutation, useApiQuery } from "../api/queries.js";
import { applyTheme, storedTheme } from "./theme.js";

/** Four colour dots drawn in `theme` (daisyUI scopes a theme to any element with data-theme). */
function Swatch({ theme }: { theme: string }) {
	return (
		<span
			data-theme={theme}
			className="grid shrink-0 grid-cols-4 gap-0.5 rounded bg-base-100 p-1"
			aria-hidden
		>
			<span className="size-2 rounded-full bg-base-content" />
			<span className="size-2 rounded-full bg-primary" />
			<span className="size-2 rounded-full bg-secondary" />
			<span className="size-2 rounded-full bg-accent" />
		</span>
	);
}

/**
 * Header theme dropdown. The server's setting wins whenever it loads or a
 * live `settings` event refetches it (other tabs and devices); a choice
 * shows at once, is saved to the server, and is undone if the save fails.
 */
export function ThemePicker() {
	const settings = useApiQuery("getSettings");
	const [shown, setShown] = useState<string | null>(storedTheme);
	const save = useApiMutation("updateSettings");
	const server = settings.data?.theme;

	useEffect(() => {
		if (server === undefined) return;
		setShown(server);
		applyTheme(server);
	}, [server]);

	const choose = (theme: (typeof DAISYUI_THEMES)[number]) => {
		const previous = shown;
		setShown(theme);
		applyTheme(theme);
		save.mutate(
			{ body: { theme } },
			{
				onError: () => {
					setShown(previous);
					applyTheme(previous);
				},
			},
		);
		(document.activeElement as HTMLElement | null)?.blur();
	};

	return (
		<div className="dropdown dropdown-end">
			<button
				type="button"
				tabIndex={0}
				className="btn btn-ghost btn-sm"
				aria-label="theme"
			>
				<Swatch theme={shown ?? "light"} />
				<span className="hidden sm:inline">{shown ?? "system"}</span>
			</button>
			<ul className="dropdown-content menu z-20 max-h-96 w-52 flex-nowrap overflow-y-auto rounded-box bg-base-200 p-1 shadow">
				{DAISYUI_THEMES.map((theme) => (
					<li key={theme}>
						<button
							type="button"
							className={theme === shown ? "menu-active" : ""}
							onClick={() => choose(theme)}
						>
							<Swatch theme={theme} />
							{theme}
						</button>
					</li>
				))}
			</ul>
		</div>
	);
}
