//! Status picker overlay for features and roadmaps (plan statuses).

use crossterm::event::{KeyCode, KeyEvent};
use ratatui::buffer::Buffer;
use ratatui::layout::Rect;
use ratatui::style::Style;
use ratatui::text::{Line, Span};
use ratatui::widgets::Widget;

use super::overlay::render_overlay;
use crate::cmd::Cmd;
use crate::context::TuiContext;
use crate::input::FooterCommand;
use crate::model::{ActiveOverlay, Model};
use crate::msg::{Msg, OverlayMsg, PlanOpMsg};
use crate::plan::{STATUSES, status_name};

/// All keys are captured (modal): j/k move, Enter/Space pick, 1-5 pick
/// directly, Esc cancels.
pub fn handle_key(key: KeyEvent) -> Msg {
    let msg = match key.code {
        KeyCode::Esc => OverlayMsg::StatusPickerCancelled,
        KeyCode::Char('j') | KeyCode::Down => OverlayMsg::StatusPickerNavigate { delta: 1 },
        KeyCode::Char('k') | KeyCode::Up => OverlayMsg::StatusPickerNavigate { delta: -1 },
        KeyCode::Char(' ') | KeyCode::Enter => OverlayMsg::StatusPickerConfirm,
        KeyCode::Char(c @ '1'..='9') => OverlayMsg::StatusPickerQuickSelect {
            digit: (c as u8 - b'0') as usize,
        },
        _ => OverlayMsg::Consumed,
    };
    Msg::Overlay(msg)
}

pub fn footer_commands() -> Vec<FooterCommand> {
    [
        ("j/k", "Navigate"),
        ("1-5", "Quick set"),
        ("Space", "Confirm"),
        ("Esc", "Close"),
    ]
    .into_iter()
    .map(|(key, description)| FooterCommand {
        key_label: key.to_string(),
        description: description.to_string(),
        common: false,
    })
    .collect()
}

/// Open, move, pick or cancel; picking sends the status change.
pub fn handle_overlay(mut model: Model, msg: OverlayMsg) -> (Model, Vec<Cmd>) {
    let picked = match (msg, model.active_overlay.as_mut()) {
        (OverlayMsg::OpenStatusPicker { kind, id, current }, _) => {
            let cursor = STATUSES.iter().position(|s| *s == current).unwrap_or(0);
            model.open_overlay(ActiveOverlay::StatusPicker { kind, id, cursor });
            None
        }
        (
            OverlayMsg::StatusPickerNavigate { delta },
            Some(ActiveOverlay::StatusPicker { cursor, .. }),
        ) => {
            *cursor = crate::plan::step(*cursor, STATUSES.len(), delta);
            None
        }
        (OverlayMsg::StatusPickerConfirm, Some(ActiveOverlay::StatusPicker { cursor, .. })) => {
            Some(*cursor)
        }
        (
            OverlayMsg::StatusPickerQuickSelect { digit },
            Some(ActiveOverlay::StatusPicker { .. }),
        ) if (1..=STATUSES.len()).contains(&digit) => Some(digit - 1),
        (OverlayMsg::StatusPickerCancelled, _) => {
            model.close_overlay();
            None
        }
        _ => None,
    };
    let Some(index) = picked else {
        return (model, vec![]);
    };
    let Some(ActiveOverlay::StatusPicker { kind, id, .. }) = model.active_overlay.take() else {
        return (model, vec![]);
    };
    let op = PlanOpMsg::SetStatus {
        kind,
        id,
        status: STATUSES[index],
    };
    crate::update::update(model, Msg::PlanOp(op))
}

pub fn render_status_picker(area: Rect, buf: &mut Buffer, ctx: &TuiContext, model: &Model) {
    let Some(ActiveOverlay::StatusPicker { cursor, .. }) = &model.active_overlay else {
        return;
    };
    let height = STATUSES.len() as u16 + 2;
    let inner = render_overlay(area, buf, ctx, " Status ", 30, height);
    let theme = &ctx.theme;
    for (i, status) in STATUSES.iter().enumerate().take(inner.height as usize) {
        let row = Rect::new(inner.x, inner.y + i as u16, inner.width, 1);
        let style = if i == *cursor {
            Style::default().fg(theme.primary_content).bg(theme.primary)
        } else {
            Style::default().fg(theme.base_content).bg(theme.base_200)
        };
        buf.set_style(row, style);
        let text = format!(" {}. {}", i + 1, status_name(*status));
        Line::from(Span::raw(text)).style(style).render(row, buf);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plan::PlanKind;
    use crossterm::event::KeyModifiers;
    use urukui::api::PlanStatus;

    fn open() -> Model {
        let msg = OverlayMsg::OpenStatusPicker {
            kind: PlanKind::Feature,
            id: "F-1".into(),
            current: PlanStatus::Planned,
        };
        handle_overlay(Model::initial(), msg).0
    }

    fn sent(cmds: &[Cmd]) -> Option<&PlanOpMsg> {
        cmds.iter().find_map(|c| match c {
            Cmd::PlanOp { op, .. } => Some(op),
            _ => None,
        })
    }

    #[test]
    fn opens_on_the_current_status_and_confirms_the_cursor() {
        let model = open();
        assert!(matches!(
            model.active_overlay,
            Some(ActiveOverlay::StatusPicker { cursor: 1, .. })
        ));
        let (model, _) = handle_overlay(model, OverlayMsg::StatusPickerNavigate { delta: 1 });
        let (model, cmds) = handle_overlay(model, OverlayMsg::StatusPickerConfirm);
        assert!(model.active_overlay.is_none());
        assert_eq!(
            sent(&cmds),
            Some(&PlanOpMsg::SetStatus {
                kind: PlanKind::Feature,
                id: "F-1".into(),
                status: PlanStatus::InProgress,
            })
        );
    }

    #[test]
    fn digits_pick_and_out_of_range_digits_do_not() {
        let (model, cmds) =
            handle_overlay(open(), OverlayMsg::StatusPickerQuickSelect { digit: 9 });
        assert!(sent(&cmds).is_none());
        assert!(model.active_overlay.is_some());
        let (_, cmds) = handle_overlay(model, OverlayMsg::StatusPickerQuickSelect { digit: 5 });
        assert!(matches!(
            sent(&cmds),
            Some(PlanOpMsg::SetStatus {
                status: PlanStatus::Canceled,
                ..
            })
        ));
        let (model, _) = handle_overlay(open(), OverlayMsg::StatusPickerCancelled);
        assert!(model.active_overlay.is_none());
    }

    #[test]
    fn keys_are_modal() {
        let key = |c| handle_key(KeyEvent::new(c, KeyModifiers::NONE));
        assert!(matches!(
            key(KeyCode::Char('3')),
            Msg::Overlay(OverlayMsg::StatusPickerQuickSelect { digit: 3 })
        ));
        assert!(matches!(
            key(KeyCode::Char('x')),
            Msg::Overlay(OverlayMsg::Consumed)
        ));
    }
}
