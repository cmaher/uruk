use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use ratatui::buffer::Buffer;
use ratatui::layout::Rect;
use ratatui::style::{Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::Widget;

use crate::context::TuiContext;
use crate::theme;

use super::overlay::render_overlay;
use crate::cmd::Cmd;
use crate::input::FooterCommand;
use crate::model::{ActiveOverlay, Model};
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
/// All keys are captured (modal); Ctrl+C quits, as on the pages. h/l switch
/// columns, j/k navigate (k from the top of a column
/// reaches "Follow the OS"), Space/Enter applies, Esc closes.
pub fn handle_key(key: KeyEvent) -> Msg {
    if key.modifiers.contains(KeyModifiers::CONTROL) && key.code == KeyCode::Char('c') {
        return Msg::Quit;
    }
    let navigate = |direction| Msg::Overlay(OverlayMsg::SettingsNavigate { direction });
    match key.code {
        KeyCode::Esc => Msg::Overlay(OverlayMsg::SettingsClosed),
        KeyCode::Enter | KeyCode::Char(' ') => Msg::Overlay(OverlayMsg::SettingsActivate),
        KeyCode::Char('j') | KeyCode::Down => navigate(SettingsDirection::Down),
        KeyCode::Char('k') | KeyCode::Up => navigate(SettingsDirection::Up),
        KeyCode::Char('h') | KeyCode::Left => navigate(SettingsDirection::Left),
        KeyCode::Char('l') | KeyCode::Right => navigate(SettingsDirection::Right),
        _ => Msg::Overlay(OverlayMsg::Consumed),
    }
}

/// Handle the settings overlay messages.
pub fn handle_overlay(mut model: Model, msg: OverlayMsg) -> (Model, Vec<Cmd>) {
    match msg {
        OverlayMsg::OpenSettings => {
            let state = build_settings_state(model.theme.as_deref());
            model.open_overlay(state);
        }
        OverlayMsg::SettingsClosed => model.close_overlay(),
        OverlayMsg::SettingsNavigate { direction } => navigate(&mut model, direction),
        // The overlay stays open, so the user can keep browsing themes.
        OverlayMsg::SettingsActivate => {
            if let Some(theme) = highlighted(&model) {
                return crate::live::pick_theme(model, theme);
            }
        }
        OverlayMsg::ThemeSelected(theme) => return crate::live::pick_theme(model, theme),
        _ => {}
    }
    (model, vec![])
}

/// The highlighted choice: `Some(None)` on "Follow the OS".
fn highlighted(model: &Model) -> Option<Option<String>> {
    let Some(ActiveOverlay::Settings {
        follow_os,
        active_column,
        column_cursors,
        columns,
    }) = &model.active_overlay
    else {
        return None;
    };
    if *follow_os {
        return Some(None);
    }
    let name = columns[*active_column].get(column_cursors[*active_column])?;
    Some(Some(name.clone()))
}

fn navigate(model: &mut Model, direction: SettingsDirection) {
    let Some(ActiveOverlay::Settings {
        follow_os,
        active_column,
        column_cursors,
        columns,
    }) = &mut model.active_overlay
    else {
        return;
    };
    let col = match direction {
        SettingsDirection::Left => active_column.saturating_sub(1),
        SettingsDirection::Right => (*active_column + 1).min(columns.len() - 1),
        SettingsDirection::Down | SettingsDirection::Up => *active_column,
    };
    *active_column = col;
    let cursor = &mut column_cursors[col];
    match direction {
        SettingsDirection::Down if *follow_os => *follow_os = false,
        SettingsDirection::Down => *cursor += 1,
        SettingsDirection::Up if *cursor == 0 => *follow_os = true,
        SettingsDirection::Up if !*follow_os => *cursor -= 1,
        _ => {}
    }
    *cursor = snap_cursor(*cursor, columns[col].len());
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
            description: "Close".to_string(),
            common: false,
        },
    ]
}

/// Render the settings overlay: "Follow the OS", then the light and dark
/// columns.
pub fn render_settings_overlay(area: Rect, buf: &mut Buffer, ctx: &TuiContext, model: &Model) {
    let Some(ActiveOverlay::Settings {
        follow_os,
        active_column,
        column_cursors,
        columns,
    }) = &model.active_overlay
    else {
        return;
    };

    let max_rows = columns.iter().map(Vec::len).max().unwrap_or(0);
    let height = (max_rows as u16 + 2).min(area.height.saturating_sub(4)) + 2;
    let width = 40u16.min(area.width.saturating_sub(4));
    let inner = render_overlay(area, buf, ctx, " Theme ", width, height);

    if inner.height == 0 || inner.width == 0 {
        return;
    }

    let row_area = Rect::new(inner.x, inner.y, inner.width, 1);
    let style = item_style(ctx, *follow_os);
    buf.set_style(row_area, style);
    Line::from(" Follow the OS")
        .style(style)
        .render(row_area, buf);

    let col_width = inner.width / 2;
    let columns_top = inner.y + 1;
    let columns_height = inner.height - 1;
    for (col_index, items) in columns.iter().enumerate() {
        let x = inner.x + col_index as u16 * col_width;
        let w = if col_index == 0 {
            col_width
        } else {
            inner.width - col_width
        };
        let column = Rect::new(x, columns_top, w, columns_height);
        let active = col_index == *active_column && !*follow_os;
        let cursor = column_cursors[col_index];
        render_theme_column(column, buf, ctx, col_index, (cursor, active), items);
    }
}

fn item_style(ctx: &TuiContext, selected: bool) -> Style {
    let theme = &ctx.theme;
    if selected {
        Style::default().fg(theme.primary_content).bg(theme.primary)
    } else {
        Style::default().fg(theme.base_content).bg(theme.base_200)
    }
}

/// One column of theme names, scrolled to keep its cursor row in view; the
/// cursor is highlighted when `cursor.1` (the active column).
fn render_theme_column(
    area: Rect,
    buf: &mut Buffer,
    ctx: &TuiContext,
    col_index: usize,
    (position, active): (usize, bool),
    items: &[String],
) {
    let cursor = active.then_some(position);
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

    // Render the items that fit below the header, from the scroll offset.
    let visible = usize::from(area.height.saturating_sub(1));
    let offset = (position + 1).saturating_sub(visible);
    for (row, (i, name)) in items
        .iter()
        .enumerate()
        .skip(offset)
        .take(visible)
        .enumerate()
    {
        let row_y = area.y + 1 + row as u16;
        let row_area = Rect::new(area.x, row_y, area.width, 1);
        let style = item_style(ctx, cursor == Some(i));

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

/// The settings overlay on the `theme` setting: the built-in themes, split
/// into light and dark, the cursor on the current one ("Follow the OS" when
/// the setting is null or not a built-in theme).
pub fn build_settings_state(setting: Option<&str>) -> ActiveOverlay {
    let (light, dark): (Vec<&str>, Vec<&str>) = theme::BUILTIN_THEME_NAMES
        .iter()
        .partition(|name| is_light_theme(name));
    let owned = |names: Vec<&str>| names.into_iter().map(str::to_string).collect::<Vec<_>>();
    let columns = [owned(light), owned(dark)];
    let current = setting.and_then(|name| {
        columns
            .iter()
            .enumerate()
            .find_map(|(col, items)| Some((col, items.iter().position(|n| n == name)?)))
    });
    let mut column_cursors = [0; 2];
    if let Some((col, row)) = current {
        column_cursors[col] = row;
    }
    ActiveOverlay::Settings {
        follow_os: current.is_none(),
        active_column: current.map_or(0, |(col, _)| col),
        column_cursors,
        columns,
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
    use crate::test_support::key;

    #[test]
    fn handle_key_esc_closes() {
        assert!(matches!(
            handle_key(key(KeyCode::Esc)),
            Msg::Overlay(OverlayMsg::SettingsClosed)
        ));
    }

    #[test]
    fn ctrl_c_quits_from_the_settings_overlay() {
        let ctrl_c = KeyEvent::new(KeyCode::Char('c'), KeyModifiers::CONTROL);
        assert!(matches!(handle_key(ctrl_c), Msg::Quit));
        let mut model = Model::initial();
        model.open_overlay(build_settings_state(None));
        let (model, _) = crate::update::update(model, Msg::KeyPressed(ctrl_c));
        assert!(model.should_quit);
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
        match build_settings_state(None) {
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

    /// The cursor: (follow_os, active column, that column's highlighted name).
    fn cursor(model: &Model) -> (bool, usize, Option<String>) {
        match &model.active_overlay {
            Some(ActiveOverlay::Settings {
                follow_os,
                active_column,
                column_cursors,
                columns,
            }) => (
                *follow_os,
                *active_column,
                columns[*active_column]
                    .get(column_cursors[*active_column])
                    .cloned(),
            ),
            other => panic!("expected settings, got {other:?}"),
        }
    }

    fn open_on(theme: Option<&str>) -> Model {
        let mut model = Model::initial();
        model.theme = theme.map(str::to_string);
        handle_overlay(model, OverlayMsg::OpenSettings).0
    }

    fn go(model: Model, direction: SettingsDirection) -> Model {
        handle_overlay(model, OverlayMsg::SettingsNavigate { direction }).0
    }

    #[test]
    fn opens_on_the_current_theme() {
        assert_eq!(
            cursor(&open_on(Some("nord"))),
            (false, 1, Some("nord".into()))
        );
        assert_eq!(
            cursor(&open_on(Some("cupcake"))),
            (false, 0, Some("cupcake".into()))
        );
        assert!(cursor(&open_on(None)).0, "null follows the OS");
        assert!(cursor(&open_on(Some("gone"))).0, "unknown: the default");
    }

    #[test]
    fn follow_the_os_sits_above_the_columns_and_saves_null() {
        let model = open_on(Some("acid"));
        assert_eq!(cursor(&model), (false, 0, Some("acid".into())));
        let model = go(model, SettingsDirection::Up);
        assert!(cursor(&model).0);
        let (model, cmds) = handle_overlay(model, OverlayMsg::SettingsActivate);
        assert_eq!(model.theme, None);
        assert!(matches!(
            cmds.as_slice(),
            [Cmd::SaveTheme { theme: None, previous }] if previous.as_deref() == Some("acid")
        ));
        assert!(model.active_overlay.is_some(), "stays open");
        let model = go(model, SettingsDirection::Down);
        assert_eq!(cursor(&model), (false, 0, Some("acid".into())));
    }

    #[test]
    fn navigation_moves_within_and_across_columns() {
        let model = go(open_on(Some("acid")), SettingsDirection::Down);
        assert_eq!(cursor(&model).2.as_deref(), Some("autumn"));
        let model = go(model, SettingsDirection::Right);
        assert_eq!(cursor(&model), (false, 1, Some("abyss".into())));
        let (model, cmds) = handle_overlay(model, OverlayMsg::SettingsActivate);
        assert_eq!(model.theme.as_deref(), Some("abyss"));
        assert_eq!(cmds.len(), 1);
        let (model, _) = handle_overlay(model, OverlayMsg::SettingsClosed);
        assert!(model.active_overlay.is_none());
    }

    /// The overlay drawn in a 50x12 area, as text.
    fn screen(model: &Model) -> String {
        let area = Rect::new(0, 0, 50, 12);
        let mut buf = Buffer::empty(area);
        render_settings_overlay(area, &mut buf, &TuiContext::default(), model);
        (0..area.height)
            .map(|y| {
                (0..area.width)
                    .map(|x| buf[(x, y)].symbol())
                    .collect::<String>()
            })
            .collect::<Vec<_>>()
            .join("\n")
    }

    #[test]
    fn short_areas_scroll_each_column_to_its_cursor() {
        let last_light = theme::BUILTIN_THEME_NAMES
            .iter()
            .rfind(|n| is_light_theme(n))
            .unwrap();
        let last_dark = theme::BUILTIN_THEME_NAMES
            .iter()
            .rfind(|n| !is_light_theme(n))
            .unwrap();
        let model = open_on(Some(last_light));
        let text = screen(&model);
        assert!(text.contains("Follow the OS"), "{text}");
        assert!(text.contains(last_light), "{text}");
        assert!(!text.contains(" acid "), "scrolled past the top: {text}");

        let model = open_on(Some(last_dark));
        let text = screen(&model);
        assert!(text.contains("Follow the OS"), "{text}");
        assert!(text.contains(last_dark), "{text}");
        assert!(
            text.contains(" acid "),
            "the light column stays at its cursor: {text}"
        );
    }
}
