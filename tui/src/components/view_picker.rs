use crossterm::event::{KeyCode, KeyEvent};
use ratatui::buffer::Buffer;
use ratatui::layout::Rect;
use ratatui::style::Style;
use ratatui::text::{Line, Span};
use ratatui::widgets::Widget;

use crate::context::TuiContext;

use super::overlay::render_overlay;
use crate::input::FooterCommand;
use crate::model::{ActiveOverlay, Model};
use crate::msg::{Msg, OverlayMsg};

/// Handle a key event for the view picker overlay.
///
/// All keys are captured (modal). j/k navigate, Enter/Space confirm,
/// number keys quick-select (1-indexed), Esc cancels.
pub fn handle_key(key: KeyEvent) -> Msg {
    match key.code {
        KeyCode::Esc => Msg::Overlay(OverlayMsg::ViewPickerCancelled),
        KeyCode::Char('j') | KeyCode::Down => {
            Msg::Overlay(OverlayMsg::ViewPickerNavigate { delta: 1 })
        }
        KeyCode::Char('k') | KeyCode::Up => {
            Msg::Overlay(OverlayMsg::ViewPickerNavigate { delta: -1 })
        }
        KeyCode::Char(' ') | KeyCode::Enter => Msg::Overlay(OverlayMsg::ViewPickerConfirm),
        KeyCode::Char(c @ '1'..='9') => Msg::Overlay(OverlayMsg::ViewPickerQuickSelect {
            digit: (c as u8 - b'0') as usize,
        }),
        _ => Msg::Overlay(OverlayMsg::Consumed),
    }
}

/// Footer commands for the view picker overlay.
pub fn footer_commands() -> Vec<FooterCommand> {
    vec![
        FooterCommand {
            key_label: "j/k".to_string(),
            description: "Navigate".to_string(),
            common: false,
        },
        FooterCommand {
            key_label: "Enter".to_string(),
            description: "Open view".to_string(),
            common: false,
        },
        FooterCommand {
            key_label: "Esc".to_string(),
            description: "Close".to_string(),
            common: false,
        },
    ]
}

/// Render the view picker from the loaded views; the active view is marked.
pub fn render_view_picker(area: Rect, buf: &mut Buffer, ctx: &TuiContext, model: &Model) {
    let cursor = match &model.active_overlay {
        Some(ActiveOverlay::ViewPicker { cursor }) => *cursor,
        _ => return,
    };
    let views = model
        .ticket_list
        .views
        .data()
        .map_or(&[][..], Vec::as_slice);
    let active_id = model
        .ticket_list
        .active_view
        .as_ref()
        .map(|v| v.id.as_str());

    let height = (views.len().max(1) as u16) + 2;
    let width = views
        .iter()
        .map(|v| v.name.chars().count() as u16 + 8)
        .max()
        .unwrap_or(0)
        .clamp(24, area.width.saturating_sub(4).max(24));
    let inner = render_overlay(area, buf, ctx, " Views ", width, height);

    let theme = &ctx.theme;
    if views.is_empty() && inner.height > 0 {
        let style = Style::default().fg(theme.base_content).bg(theme.base_200);
        let row_area = Rect::new(inner.x, inner.y, inner.width, 1);
        Line::from(Span::raw(" No saved views"))
            .style(style)
            .render(row_area, buf);
        return;
    }
    for (i, view) in views.iter().enumerate() {
        if i as u16 >= inner.height {
            break;
        }
        let row_area = Rect::new(inner.x, inner.y + i as u16, inner.width, 1);
        let style = if i == cursor {
            Style::default().fg(theme.primary_content).bg(theme.primary)
        } else {
            Style::default().fg(theme.base_content).bg(theme.base_200)
        };
        buf.set_style(row_area, style);
        let mark = if Some(view.id.as_str()) == active_id {
            "•"
        } else {
            " "
        };
        let text = format!(" {}.{mark}{}", i + 1, view.name);
        Line::from(Span::raw(text))
            .style(style)
            .render(row_area, buf);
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
    fn keys_map_to_picker_messages() {
        assert!(matches!(
            handle_key(key(KeyCode::Esc)),
            Msg::Overlay(OverlayMsg::ViewPickerCancelled)
        ));
        assert!(matches!(
            handle_key(key(KeyCode::Char('j'))),
            Msg::Overlay(OverlayMsg::ViewPickerNavigate { delta: 1 })
        ));
        assert!(matches!(
            handle_key(key(KeyCode::Enter)),
            Msg::Overlay(OverlayMsg::ViewPickerConfirm)
        ));
        assert!(matches!(
            handle_key(key(KeyCode::Char('3'))),
            Msg::Overlay(OverlayMsg::ViewPickerQuickSelect { digit: 3 })
        ));
        assert!(matches!(
            handle_key(key(KeyCode::Char('0'))),
            Msg::Overlay(OverlayMsg::Consumed)
        ));
    }
}
