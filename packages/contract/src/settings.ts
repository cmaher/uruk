import { z } from "zod";

/**
 * Every daisyUI v5 theme (daisyui 5.8.3, `daisyui/theme/object.js`), sorted.
 * A server test checks this against the installed package.
 */
export const DAISYUI_THEMES = [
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
] as const;

export const daisyuiThemeSchema = z.enum(DAISYUI_THEMES);
export type DaisyuiTheme = z.infer<typeof daisyuiThemeSchema>;

/** Web UI settings; `null` when never chosen (the UI then follows the OS). Keys mirror core's `UI_SETTING_KEYS`. */
export const uiSettingsSchema = z.object({
	theme: z.string().nullable(),
});

/** `null` clears a setting; an absent key leaves it unchanged. */
export const updateUiSettingsRequest = z.strictObject({
	theme: daisyuiThemeSchema.nullable().optional(),
});
