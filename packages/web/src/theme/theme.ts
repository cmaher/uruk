import { DAISYUI_THEMES, type DaisyuiTheme } from "@uruk/contract";

/** localStorage mirror of the server setting; `public/theme-init.js` reads it before the bundle loads. */
export const THEME_KEY = "uruk_theme";

export function isTheme(value: unknown): value is DaisyuiTheme {
	return (DAISYUI_THEMES as readonly unknown[]).includes(value);
}

/** The OS preference, as the daisyUI theme to follow before any choice. */
export function systemTheme(): DaisyuiTheme {
	return window.matchMedia?.("(prefers-color-scheme: dark)").matches
		? "dark"
		: "light";
}

/** The mirrored choice, ignoring anything that is not a daisyUI theme. */
export function storedTheme(): DaisyuiTheme | null {
	let value: string | null = null;
	try {
		value = localStorage.getItem(THEME_KEY);
	} catch {
		return null;
	}
	return isTheme(value) ? value : null;
}

/**
 * Shows `theme` (or the OS theme for `null`) and mirrors the choice into
 * localStorage, so the next load starts in it. Anything that is not a
 * daisyUI theme (a newer server's value) is treated as no choice.
 */
export function applyTheme(theme: string | null): void {
	const chosen = isTheme(theme) ? theme : null;
	document.documentElement.setAttribute("data-theme", chosen ?? systemTheme());
	try {
		if (chosen) localStorage.setItem(THEME_KEY, chosen);
		else localStorage.removeItem(THEME_KEY);
	} catch {
		// Storage blocked: the theme still applies for this page.
	}
}
