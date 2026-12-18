use ratatui::style::Color;

/// Semantic color theme for the TUI.
///
/// Contains 20 named colors following the daisyUI semantic naming convention,
/// plus a `border_rounded` flag controlling border style. Built-in themes are
/// generated at compile time from `themes/themes.css`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Theme {
    pub base_100: Color,
    pub base_200: Color,
    pub base_300: Color,
    pub base_content: Color,
    pub primary: Color,
    pub primary_content: Color,
    pub secondary: Color,
    pub secondary_content: Color,
    pub accent: Color,
    pub accent_content: Color,
    pub neutral: Color,
    pub neutral_content: Color,
    pub info: Color,
    pub info_content: Color,
    pub success: Color,
    pub success_content: Color,
    pub warning: Color,
    pub warning_content: Color,
    pub error: Color,
    pub error_content: Color,
    pub border_rounded: bool,
}

/// Private module to include the generated code which creates `Theme` structs
/// without `border_rounded`. We define a compatible struct here and re-export
/// through conversion functions.
mod generated {
    #![allow(clippy::too_many_lines)]
    use ratatui::style::Color;

    /// Color-only theme struct matching the generated code's struct literals
    /// (20 color fields, no `border_rounded`).
    #[derive(Debug, Clone)]
    pub struct Theme {
        pub base_100: Color,
        pub base_200: Color,
        pub base_300: Color,
        pub base_content: Color,
        pub primary: Color,
        pub primary_content: Color,
        pub secondary: Color,
        pub secondary_content: Color,
        pub accent: Color,
        pub accent_content: Color,
        pub neutral: Color,
        pub neutral_content: Color,
        pub info: Color,
        pub info_content: Color,
        pub success: Color,
        pub success_content: Color,
        pub warning: Color,
        pub warning_content: Color,
        pub error: Color,
        pub error_content: Color,
    }

    include!(concat!(env!("OUT_DIR"), "/builtin_themes.rs"));
}

/// Returns a built-in theme by name with `border_rounded` defaulting to `false`.
pub fn builtin_theme(name: &str) -> Option<Theme> {
    generated::builtin_theme(name).map(|g| Theme {
        base_100: g.base_100,
        base_200: g.base_200,
        base_300: g.base_300,
        base_content: g.base_content,
        primary: g.primary,
        primary_content: g.primary_content,
        secondary: g.secondary,
        secondary_content: g.secondary_content,
        accent: g.accent,
        accent_content: g.accent_content,
        neutral: g.neutral,
        neutral_content: g.neutral_content,
        info: g.info,
        info_content: g.info_content,
        success: g.success,
        success_content: g.success_content,
        warning: g.warning,
        warning_content: g.warning_content,
        error: g.error,
        error_content: g.error_content,
        border_rounded: false,
    })
}

/// All built-in theme names, sorted alphabetically.
pub const BUILTIN_THEME_NAMES: &[&str] = generated::BUILTIN_THEME_NAMES;

/// Returns a theme that uses ANSI color indices, delegating color rendering to
/// the terminal's own palette. Works in any terminal without truecolor support.
pub fn system_theme() -> Theme {
    Theme {
        base_100: Color::Reset,
        base_200: Color::Black,
        base_300: Color::DarkGray,
        base_content: Color::Reset,
        primary: Color::Blue,
        primary_content: Color::White,
        secondary: Color::Cyan,
        secondary_content: Color::White,
        accent: Color::Magenta,
        accent_content: Color::White,
        neutral: Color::Black,
        neutral_content: Color::DarkGray,
        info: Color::Cyan,
        info_content: Color::DarkGray,
        success: Color::Green,
        success_content: Color::White,
        warning: Color::Yellow,
        warning_content: Color::Black,
        error: Color::Red,
        error_content: Color::White,
        border_rounded: true,
    }
}

/// The theme used when none is chosen.
pub const DEFAULT_THEME: &str = "system";

impl Theme {
    /// Resolve a theme by name: "system" and unknown names use
    /// system_theme(); built-in names use the built-in theme.
    pub fn resolve(name: &str) -> Self {
        if name == "system" {
            return system_theme();
        }
        builtin_theme(name).unwrap_or_else(system_theme)
    }
}

/// The theme to show for the `theme` setting shared with the web UI:
/// `None` (never chosen) and names the TUI doesn't have use the default.
pub fn setting_name(setting: Option<&str>) -> &str {
    match setting {
        Some(name) if BUILTIN_THEME_NAMES.contains(&name) => name,
        _ => DEFAULT_THEME,
    }
}

/// Emit a warning to stderr if `name` is a truecolor theme and the terminal
/// does not advertise 24-bit color support via `COLORTERM`. Called before
/// the terminal is taken over, so the warning stays readable.
pub fn check_truecolor_support(name: &str) {
    if name == DEFAULT_THEME {
        return;
    }
    match std::env::var("COLORTERM") {
        Ok(val) if val == "truecolor" || val == "24bit" => {}
        _ => {
            eprintln!(
                "warning: COLORTERM is not set to 'truecolor' or '24bit'; \
                 theme colors may not render correctly"
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builtin_dark_theme_exists() {
        assert!(builtin_theme("dark").is_some());
    }

    #[test]
    fn builtin_theme_names_contains_dark() {
        assert!(BUILTIN_THEME_NAMES.contains(&"dark"));
    }

    #[test]
    fn resolve_falls_back_to_system() {
        let resolved = Theme::resolve("nonexistent_theme_xyz");
        assert_eq!(resolved, system_theme());
    }

    #[test]
    fn resolve_uses_builtin_by_name() {
        // Pick a theme that is not "dark" (if available).
        if BUILTIN_THEME_NAMES.len() > 1 {
            let name = BUILTIN_THEME_NAMES.iter().find(|&&n| n != "dark").unwrap();
            let resolved = Theme::resolve(name);
            let expected = builtin_theme(name).unwrap();
            assert_eq!(resolved, expected);
        }
    }

    /// Helper: returns true when a color is an ANSI variant (not Rgb).
    fn is_ansi(color: Color) -> bool {
        !matches!(color, Color::Rgb(_, _, _))
    }

    #[test]
    fn system_theme_uses_ansi_colors() {
        let t = system_theme();
        assert!(is_ansi(t.base_100), "base_100 should be ANSI");
        assert!(is_ansi(t.base_200), "base_200 should be ANSI");
        assert!(is_ansi(t.base_300), "base_300 should be ANSI");
        assert!(is_ansi(t.base_content), "base_content should be ANSI");
        assert!(is_ansi(t.primary), "primary should be ANSI");
        assert!(is_ansi(t.primary_content), "primary_content should be ANSI");
        assert!(is_ansi(t.secondary), "secondary should be ANSI");
        assert!(
            is_ansi(t.secondary_content),
            "secondary_content should be ANSI"
        );
        assert!(is_ansi(t.accent), "accent should be ANSI");
        assert!(is_ansi(t.accent_content), "accent_content should be ANSI");
        assert!(is_ansi(t.neutral), "neutral should be ANSI");
        assert!(is_ansi(t.neutral_content), "neutral_content should be ANSI");
        assert!(is_ansi(t.info), "info should be ANSI");
        assert!(is_ansi(t.info_content), "info_content should be ANSI");
        assert!(is_ansi(t.success), "success should be ANSI");
        assert!(is_ansi(t.success_content), "success_content should be ANSI");
        assert!(is_ansi(t.warning), "warning should be ANSI");
        assert!(is_ansi(t.warning_content), "warning_content should be ANSI");
        assert!(is_ansi(t.error), "error should be ANSI");
        assert!(is_ansi(t.error_content), "error_content should be ANSI");
    }

    #[test]
    fn resolve_defaults_to_system() {
        let resolved = Theme::resolve(DEFAULT_THEME);
        assert_eq!(resolved, system_theme());
    }

    #[test]
    fn setting_name_uses_known_names_else_the_default() {
        assert_eq!(setting_name(Some("dracula")), "dracula");
        assert_eq!(setting_name(Some("no-such-theme")), DEFAULT_THEME);
        assert_eq!(setting_name(None), DEFAULT_THEME);
    }

    #[test]
    fn resolve_system_by_name() {
        let resolved = Theme::resolve("system");
        assert_eq!(resolved, system_theme());
    }
}
