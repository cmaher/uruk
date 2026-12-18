use crate::theme::{DEFAULT_THEME, Theme};

/// Cross-cutting context passed to all TUI render functions.
///
/// Holds the resolved theme so that widgets can access colors without
/// threading them through every call.
#[derive(Debug, Clone)]
pub struct TuiContext {
    pub theme: Theme,
}

impl TuiContext {
    /// The context for a theme name (unknown names use the default theme).
    pub fn new(theme_name: &str) -> Self {
        Self {
            theme: Theme::resolve(theme_name),
        }
    }

    /// Swap the active theme by name.
    pub fn swap_theme(&mut self, name: &str) {
        self.theme = Theme::resolve(name);
    }
}

impl Default for TuiContext {
    fn default() -> Self {
        Self::new(DEFAULT_THEME)
    }
}
