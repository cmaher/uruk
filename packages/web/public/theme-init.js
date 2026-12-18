// Applies the theme before the bundle loads, so the page never flashes the
// wrong one. An external file because the server's CSP forbids inline
// scripts. Same rules as src/theme/theme.ts (THEME_KEY, isTheme,
// systemTheme); theme.test.ts checks the list against DAISYUI_THEMES.
(() => {
	const THEMES = [
		"abyss",
		"acid",
		"aqua",
		"autumn",
		"black",
		"bumblebee",
		"business",
		"caramellatte",
		"cmyk",
		"coffee",
		"corporate",
		"cupcake",
		"cyberpunk",
		"dark",
		"dim",
		"dracula",
		"emerald",
		"fantasy",
		"forest",
		"garden",
		"halloween",
		"lemonade",
		"light",
		"lofi",
		"luxury",
		"night",
		"nord",
		"pastel",
		"retro",
		"silk",
		"sunset",
		"synthwave",
		"valentine",
		"winter",
		"wireframe",
	];
	let theme = null;
	try {
		theme = localStorage.getItem("uruk_theme");
	} catch {
		// Storage blocked: fall back to the OS preference.
	}
	if (!THEMES.includes(theme)) {
		theme = matchMedia("(prefers-color-scheme: dark)").matches
			? "dark"
			: "light";
	}
	document.documentElement.setAttribute("data-theme", theme);
})();
