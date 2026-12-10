use crossterm::event::{KeyCode, KeyEvent};
use ratatui::buffer::Buffer;
use ratatui::layout::Rect;
use ratatui::style::{Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::Widget;

use crate::context::TuiContext;
use crate::theme;

use super::overlay::render_overlay;
use crate::input::FooterCommand;
use crate::model::{ActiveOverlay, Model, SettingsLevel};
use crate::msg::{Msg, OverlayMsg, SettingsDirection};

/// daisyUI theme classification: built-in themes known to be light.
const LIGHT_THEMES: &[&str] = &[
    "autumn",
    "bumblebee",
    "caramellatte",
    "cmyk",
    "corporate",
    "cupcake",
    "cyberpunk",
    "emerald",
    "fantasy",
    "garden",
    "lemonade",
    "light",
    "lofi",
    "pastel",
    "retro",
    "silk",
    "valentine",
    "winter",
    "wireframe",
    "acid",
];

/// Classify a built-in theme as light or dark.
fn is_light_theme(name: &str) -> bool {
    LIGHT_THEMES.contains(&name)
}

/// Handle a key event for the settings overlay.
///
/// All keys are captured (modal). At the top level, Esc closes and
/// 1/Enter/Space enters the theme picker. In the theme picker, h/l switch
/// columns, j/k navigate, Space applies, Esc goes back.
pub fn handle_key(key: KeyEvent) -> Msg {
    match key.code {
        KeyCode::Esc => Msg::Overlay(OverlayMsg::SettingsEsc),
        KeyCode::Char('1') | KeyCode::Enter | KeyCode::Char(' ') => {
            Msg::Overlay(OverlayMsg::SettingsActivate)
        }
        KeyCode::Char('j') | KeyCode::Down => Msg::Overlay(OverlayMsg::SettingsNavigate {
            direction: SettingsDirection::Down,
        }),
        KeyCode::Char('k') | KeyCode::Up => Msg::Overlay(OverlayMsg::SettingsNavigate {
            direction: SettingsDirection::Up,
        }),
        KeyCode::Char('h') | KeyCode::Left => Msg::Overlay(OverlayMsg::SettingsNavigate {
            direction: SettingsDirection::Left,
        }),
        KeyCode::Char('l') | KeyCode::Right => Msg::Overlay(OverlayMsg::SettingsNavigate {
            direction: SettingsDirection::Right,
        }),
        _ => Msg::Overlay(OverlayMsg::Consumed),
    }
}

/// Footer commands for the settings overlay.
pub fn footer_commands() -> Vec<FooterCommand> {
    vec![
        FooterCommand {
            key_label: "h/l".to_string(),
            description: "Column".to_string(),
            common: false,
        },
        FooterCommand {
            key_label: "j/k".to_string(),
            description: "Navigate".to_string(),
            common: false,
        },
        FooterCommand {
            key_label: "Space".to_string(),
            description: "Apply".to_string(),
            common: false,
        },
        FooterCommand {
            key_label: "Esc".to_string(),
            description: "Back/Close".to_string(),
            common: false,
        },
    ]
}

/// Render the settings overlay from the model state.
pub fn render_settings_overlay(area: Rect, buf: &mut Buffer, ctx: &TuiContext, model: &Model) {
    if let Some(ActiveOverlay::Settings { level, .. }) = &model.active_overlay {
        match level {
            SettingsLevel::TopLevel => render_top_level(area, buf, ctx, model),
            SettingsLevel::ThemePicker => render_theme_picker(area, buf, ctx, model),
        }
    }
}

fn render_top_level(area: Rect, buf: &mut Buffer, ctx: &TuiContext, model: &Model) {
    let top_cursor = match &model.active_overlay {
        Some(ActiveOverlay::Settings { top_cursor, .. }) => *top_cursor,
        _ => return,
    };

    let inner = render_overlay(area, buf, ctx, " Settings ", 40, 3);
    let cur_theme = &ctx.theme;

    if inner.height > 0 {
        let row_area = Rect::new(inner.x, inner.y, inner.width, 1);
        let is_selected = top_cursor == 0;
        let style = if is_selected {
            Style::default()
                .fg(cur_theme.primary_content)
                .bg(cur_theme.primary)
        } else {
            Style::default()
                .fg(cur_theme.base_content)
                .bg(cur_theme.base_200)
        };
        buf.set_style(row_area, style);
        let line = Line::from(Span::raw(" 1 Theme")).style(style);
        line.render(row_area, buf);
    }
}

fn render_theme_picker(area: Rect, buf: &mut Buffer, ctx: &TuiContext, model: &Model) {
    let Some(ActiveOverlay::Settings {
        active_column,
        column_cursors,
        columns,
        ..
    }) = &model.active_overlay
    else {
        return;
    };

    let max_rows = columns.iter().map(Vec::len).max().unwrap_or(0);
    let height = (max_rows as u16 + 1).min(area.height.saturating_sub(4)) + 2;
    let width = 40u16.min(area.width.saturating_sub(4));
    let inner = render_overlay(area, buf, ctx, " Theme ", width, height);

    if inner.height == 0 || inner.width == 0 {
        return;
    }

    let col_width = inner.width / 2;
    for (col_index, items) in columns.iter().enumerate() {
        let x = inner.x + col_index as u16 * col_width;
        let w = if col_index == 0 {
            col_width
        } else {
            inner.width - col_width
        };
        let column = Rect::new(x, inner.y, w, inner.height);
        let cursor = (col_index == *active_column).then_some(column_cursors[col_index]);
        render_theme_column(column, buf, ctx, col_index, cursor, items);
    }
}

/// One column of theme names; `cursor` is set on the active column.
fn render_theme_column(
    area: Rect,
    buf: &mut Buffer,
    ctx: &TuiContext,
    col_index: usize,
    cursor: Option<usize>,
    items: &[String],
) {
    let header = if col_index == 0 { "Light" } else { "Dark" };
    let cur_theme = &ctx.theme;

    // Render header
    if area.height > 0 {
        let header_area = Rect::new(area.x, area.y, area.width, 1);
        let header_style = if cursor.is_some() {
            Style::default()
                .fg(cur_theme.accent)
                .bg(cur_theme.base_200)
                .add_modifier(Modifier::BOLD)
        } else {
            Style::default()
                .fg(cur_theme.base_content)
                .bg(cur_theme.base_200)
                .add_modifier(Modifier::DIM)
        };
        let line = Line::from(Span::raw(format!(" {header}"))).style(header_style);
        line.render(header_area, buf);
    }

    // Render items
    for (i, name) in items.iter().enumerate() {
        let row_y = area.y + 1 + i as u16;
        if row_y >= area.y + area.height {
            break;
        }
        let row_area = Rect::new(area.x, row_y, area.width, 1);
        let style = if cursor == Some(i) {
            Style::default()
                .fg(cur_theme.primary_content)
                .bg(cur_theme.primary)
        } else {
            Style::default()
                .fg(cur_theme.base_content)
                .bg(cur_theme.base_200)
        };

        buf.set_style(row_area, style);
        let truncated = truncate_name(name, area.width.saturating_sub(2) as usize);
        let line = Line::from(Span::raw(format!(" {truncated}"))).style(style);
        line.render(row_area, buf);
    }
}

/// Truncate a name to fit within a given width.
fn truncate_name(name: &str, max: usize) -> String {
    if name.len() <= max {
        name.to_string()
    } else if max > 2 {
        format!("{}..", &name[..max - 2])
    } else {
        name[..max].to_string()
    }
}

/// Build the initial settings overlay state: the built-in themes, split
/// into light and dark.
pub fn build_settings_state() -> ActiveOverlay {
    let (light, dark): (Vec<&str>, Vec<&str>) = theme::BUILTIN_THEME_NAMES
        .iter()
        .partition(|name| is_light_theme(name));
    let owned = |names: Vec<&str>| names.into_iter().map(str::to_string).collect();

    ActiveOverlay::Settings {
        level: SettingsLevel::TopLevel,
        top_cursor: 0,
        active_column: 0,
        column_cursors: [0; 2],
        columns: [owned(light), owned(dark)],
    }
}

/// Snap a column cursor to the valid range for the given column's items.
pub fn snap_cursor(cursor: usize, item_count: usize) -> usize {
    if item_count == 0 {
        0
    } else {
        cursor.min(item_count - 1)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crossterm::event::KeyModifiers;

    fn key(code: KeyCode) -> KeyEvent {
        KeyEvent::new(code, KeyModifiers::NONE)
    }

    #[test]
    fn handle_key_esc_produces_settings_esc() {
        assert!(matches!(
            handle_key(key(KeyCode::Esc)),
            Msg::Overlay(OverlayMsg::SettingsEsc)
        ));
    }

    #[test]
    fn handle_key_1_activates() {
        assert!(matches!(
            handle_key(key(KeyCode::Char('1'))),
            Msg::Overlay(OverlayMsg::SettingsActivate)
        ));
    }

    #[test]
    fn handle_key_space_activates() {
        assert!(matches!(
            handle_key(key(KeyCode::Char(' '))),
            Msg::Overlay(OverlayMsg::SettingsActivate)
        ));
    }

    #[test]
    fn handle_key_j_navigates_down() {
        assert!(matches!(
            handle_key(key(KeyCode::Char('j'))),
            Msg::Overlay(OverlayMsg::SettingsNavigate {
                direction: SettingsDirection::Down,
            })
        ));
    }

    #[test]
    fn handle_key_h_navigates_left() {
        assert!(matches!(
            handle_key(key(KeyCode::Char('h'))),
            Msg::Overlay(OverlayMsg::SettingsNavigate {
                direction: SettingsDirection::Left,
            })
        ));
    }

    #[test]
    fn handle_key_unknown_consumed() {
        assert!(matches!(
            handle_key(key(KeyCode::Char('x'))),
            Msg::Overlay(OverlayMsg::Consumed)
        ));
    }

    #[test]
    fn build_settings_state_classifies_themes() {
        match build_settings_state() {
            ActiveOverlay::Settings { columns, .. } => {
                assert!(columns[0].iter().any(|n| n == "light"));
                assert!(columns[1].iter().any(|n| n == "dark"));
                assert!(columns[0].iter().all(|n| is_light_theme(n)));
                assert!(!columns[1].iter().any(|n| is_light_theme(n)));
            }
            _ => panic!("expected Settings variant"),
        }
    }

    #[test]
    fn snap_cursor_empty() {
        assert_eq!(snap_cursor(5, 0), 0);
    }

    #[test]
    fn snap_cursor_within_range() {
        assert_eq!(snap_cursor(2, 5), 2);
    }

    #[test]
    fn snap_cursor_clamps() {
        assert_eq!(snap_cursor(10, 3), 2);
    }

    #[test]
    fn truncate_name_short() {
        assert_eq!(truncate_name("hello", 10), "hello");
    }

    #[test]
    fn truncate_name_long() {
        assert_eq!(truncate_name("caramellatte", 8), "carame..");
    }

    #[test]
    fn light_theme_classification() {
        assert!(is_light_theme("light"));
        assert!(is_light_theme("cupcake"));
        assert!(!is_light_theme("dark"));
        assert!(!is_light_theme("dracula"));
    }

    #[test]
    fn footer_commands_present() {
        let cmds = footer_commands();
        assert!(cmds.iter().any(|c| c.description == "Apply"));
        assert!(cmds.iter().any(|c| c.description == "Column"));
    }
}
