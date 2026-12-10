use crossterm::event::{KeyCode, KeyEvent};
use ratatui::buffer::Buffer;
use ratatui::layout::Rect;
use ratatui::style::Style;
use ratatui::text::{Line, Span};
use ratatui::widgets::Widget;

use crate::context::TuiContext;

use super::overlay::render_overlay;
use crate::input::FooterCommand;
use crate::model::{ActiveOverlay, LoadState, Model};
use crate::msg::{Msg, OverlayMsg};

/// Handle a key event for the project picker overlay.
///
/// All keys are captured (modal). j/k navigate, Enter/Space confirm, Esc
/// cancels.
pub fn handle_key(key: KeyEvent) -> Msg {
    match key.code {
        KeyCode::Esc => Msg::Overlay(OverlayMsg::ProjectPickerCancelled),
        KeyCode::Char('j') | KeyCode::Down => {
            Msg::Overlay(OverlayMsg::ProjectPickerNavigate { delta: 1 })
        }
        KeyCode::Char('k') | KeyCode::Up => {
            Msg::Overlay(OverlayMsg::ProjectPickerNavigate { delta: -1 })
        }
        KeyCode::Char(' ') | KeyCode::Enter => Msg::Overlay(OverlayMsg::ProjectPickerConfirm),
        _ => Msg::Overlay(OverlayMsg::Consumed),
    }
}

/// Footer commands for the project picker overlay.
pub fn footer_commands() -> Vec<FooterCommand> {
    vec![
        FooterCommand {
            key_label: "j/k".to_string(),
            description: "Navigate".to_string(),
            common: false,
        },
        FooterCommand {
            key_label: "Enter".to_string(),
            description: "Use project".to_string(),
            common: false,
        },
        FooterCommand {
            key_label: "Esc".to_string(),
            description: "Abandon".to_string(),
            common: false,
        },
    ]
}

/// Render the project picker: the loading state or the project keys.
pub fn render_project_picker(area: Rect, buf: &mut Buffer, ctx: &TuiContext, model: &Model) {
    let (projects, cursor) = match &model.active_overlay {
        Some(ActiveOverlay::ProjectPicker {
            projects, cursor, ..
        }) => (projects, *cursor),
        _ => return,
    };
    let lines: Vec<String> = match projects {
        LoadState::NotLoaded | LoadState::Loading => vec!["Loading...".to_string()],
        LoadState::Error(e) => vec![format!("Error: {e}")],
        LoadState::Loaded(keys) if keys.is_empty() => vec!["No projects".to_string()],
        LoadState::Loaded(keys) => keys.clone(),
    };
    let selectable = projects.is_loaded();

    let height = (lines.len() as u16) + 2;
    let width = lines
        .iter()
        .map(|l| l.chars().count() as u16 + 4)
        .max()
        .unwrap_or(0)
        .clamp(30, area.width.saturating_sub(4).max(30));
    let inner = render_overlay(area, buf, ctx, " Project ", width, height);

    let theme = &ctx.theme;
    for (i, text) in lines.iter().enumerate() {
        if i as u16 >= inner.height {
            break;
        }
        let row_area = Rect::new(inner.x, inner.y + i as u16, inner.width, 1);
        let style = if selectable && i == cursor {
            Style::default().fg(theme.primary_content).bg(theme.primary)
        } else {
            Style::default().fg(theme.base_content).bg(theme.base_200)
        };
        buf.set_style(row_area, style);
        Line::from(Span::raw(format!(" {text}")))
            .style(style)
            .render(row_area, buf);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crossterm::event::KeyModifiers;

    #[test]
    fn keys_map_to_picker_messages() {
        let key = |code| KeyEvent::new(code, KeyModifiers::NONE);
        assert!(matches!(
            handle_key(key(KeyCode::Esc)),
            Msg::Overlay(OverlayMsg::ProjectPickerCancelled)
        ));
        assert!(matches!(
            handle_key(key(KeyCode::Char('k'))),
            Msg::Overlay(OverlayMsg::ProjectPickerNavigate { delta: -1 })
        ));
        assert!(matches!(
            handle_key(key(KeyCode::Enter)),
            Msg::Overlay(OverlayMsg::ProjectPickerConfirm)
        ));
    }
}
