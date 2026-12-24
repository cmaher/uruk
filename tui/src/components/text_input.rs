use crossterm::event::{KeyCode, KeyEvent};
use ratatui::buffer::Buffer;
use ratatui::layout::Rect;
use ratatui::style::Style;
use ratatui::text::{Line, Span};
use ratatui::widgets::Widget;

use crate::context::TuiContext;

use super::overlay::render_overlay;
use crate::cmd::Cmd;
use crate::input::FooterCommand;
use crate::model::{ActiveOverlay, InputPurpose, Model};
use crate::msg::{Msg, OverlayMsg, TicketOpMsg};

/// All keys are captured (modal): characters append, Backspace deletes,
/// Enter submits, Esc cancels.
pub fn handle_key(key: KeyEvent) -> Msg {
    let msg = match key.code {
        KeyCode::Esc => OverlayMsg::TextInputCancelled,
        KeyCode::Enter => OverlayMsg::TextInputSubmit,
        KeyCode::Backspace => OverlayMsg::TextInputBackspace,
        KeyCode::Char(c) => OverlayMsg::TextInputChar(c),
        _ => OverlayMsg::Consumed,
    };
    Msg::Overlay(msg)
}

/// Handle the text input messages; Enter acts on the text for its purpose.
pub fn handle_overlay(mut model: Model, msg: OverlayMsg) -> (Model, Vec<Cmd>) {
    if let OverlayMsg::OpenTextInput { purpose, buffer } = msg {
        model.open_overlay(ActiveOverlay::TextInput { purpose, buffer });
        return (model, vec![]);
    }
    let Some(ActiveOverlay::TextInput { purpose, buffer }) = &mut model.active_overlay else {
        return (model, vec![]);
    };
    match msg {
        OverlayMsg::TextInputChar(c) => buffer.push(c),
        OverlayMsg::TextInputBackspace => {
            buffer.pop();
        }
        OverlayMsg::TextInputSubmit => {
            let (purpose, text) = (purpose.clone(), buffer.clone());
            model.close_overlay();
            return submit(model, purpose, text);
        }
        OverlayMsg::TextInputCancelled => model.close_overlay(),
        _ => {}
    }
    (model, vec![])
}

fn submit(mut model: Model, purpose: InputPurpose, text: String) -> (Model, Vec<Cmd>) {
    let op = match purpose {
        InputPurpose::Query => {
            let cmd = crate::pages::tickets_list::run_query(&mut model, text.trim().to_string());
            return (model, vec![cmd]);
        }
        InputPurpose::Activity { ticket_id } => {
            let message = text.trim().to_string();
            if message.is_empty() {
                return (model, vec![]);
            }
            TicketOpMsg::AddActivity { ticket_id, message }
        }
        InputPurpose::QueueAdd { queue } => {
            return crate::pages::queue_list::add_submitted(model, queue, &text);
        }
        InputPurpose::Branch { ticket_id } => TicketOpMsg::SetBranch {
            ticket_id,
            branch: text,
        },
    };
    crate::update::update(model, Msg::TicketOp(op))
}

fn title(purpose: &InputPurpose) -> &'static str {
    match purpose {
        InputPurpose::Query => " Query ",
        InputPurpose::Activity { .. } => " Add activity ",
        InputPurpose::Branch { .. } => " Branch ",
        InputPurpose::QueueAdd { .. } => " Add to queue (ticket ID) ",
    }
}

/// Footer commands for the text input overlay.
pub fn footer_commands() -> Vec<FooterCommand> {
    vec![
        FooterCommand {
            key_label: "Enter".to_string(),
            description: "Submit".to_string(),
            common: false,
        },
        FooterCommand {
            key_label: "Esc".to_string(),
            description: "Cancel".to_string(),
            common: false,
        },
    ]
}

/// Render the text input overlay, titled for its purpose.
pub fn render_text_input(
    area: Rect,
    buf: &mut Buffer,
    ctx: &TuiContext,
    purpose: &InputPurpose,
    buffer: &str,
) {
    // Wide enough for the text, up to the screen width.
    let wanted = buffer.chars().count() as u16 + 4;
    let width = wanted.clamp(30, area.width.saturating_sub(4).max(30));
    let height = 3u16; // borders + 1 line for input
    let inner = render_overlay(area, buf, ctx, title(purpose), width, height);

    if inner.height == 0 || inner.width == 0 {
        return;
    }

    let theme = &ctx.theme;
    let row_area = Rect::new(inner.x, inner.y, inner.width, 1);

    let input_style = Style::default().fg(theme.base_content).bg(theme.base_200);
    buf.set_style(row_area, input_style);

    let cursor_char = "\u{2588}"; // block cursor character
    let text = format!(" {}{}", buffer, cursor_char);
    let line = Line::from(Span::raw(text)).style(input_style);
    line.render(row_area, buf);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::key;

    #[test]
    fn handle_key_esc_cancels() {
        assert!(matches!(
            handle_key(key(KeyCode::Esc)),
            Msg::Overlay(OverlayMsg::TextInputCancelled)
        ));
    }

    #[test]
    fn handle_key_enter_submits() {
        assert!(matches!(
            handle_key(key(KeyCode::Enter)),
            Msg::Overlay(OverlayMsg::TextInputSubmit)
        ));
    }

    #[test]
    fn handle_key_backspace() {
        assert!(matches!(
            handle_key(key(KeyCode::Backspace)),
            Msg::Overlay(OverlayMsg::TextInputBackspace)
        ));
    }

    #[test]
    fn handle_key_char_input() {
        assert!(matches!(
            handle_key(key(KeyCode::Char('u'))),
            Msg::Overlay(OverlayMsg::TextInputChar('u'))
        ));
    }

    #[test]
    fn handle_key_unknown_consumed() {
        assert!(matches!(
            handle_key(key(KeyCode::Tab)),
            Msg::Overlay(OverlayMsg::Consumed)
        ));
    }

    #[test]
    fn footer_commands_present() {
        let cmds = footer_commands();
        assert!(cmds.iter().any(|c| c.description == "Submit"));
        assert!(cmds.iter().any(|c| c.description == "Cancel"));
    }
}
