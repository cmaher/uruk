use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use ratatui::buffer::Buffer;
use ratatui::layout::{Constraint, Rect};
use ratatui::style::Style;
use ratatui::text::Line;
use ratatui::widgets::{Paragraph, Widget};
use urukui::api::{Ticket, TicketListItem, TicketStatus, TicketType};

use crate::components::ThemedTable;
use crate::context::TuiContext;

use super::super::input::{FooterCommand, InputHandler, InputResult};
use super::super::model::TicketTableModel;
use super::super::msg::{Msg, NavMsg};

/// Column headers for the ticket table.
const HEADERS: [&str; 6] = ["ID", "P", "Type", "Status", "Progress", "Title"];

/// Unicode symbols for ticket status display.
const SYM_OPEN: &str = "○";
const SYM_IN_PROGRESS: &str = "◐";
const SYM_CLOSED: &str = "●";
const SYM_BLOCKED: &str = "□"; // U+25A2 White Square — not closed, has open blockers

/// Build the column width constraints for the ticket table.
/// ID(12), P(3), Type(7), Status(6), Progress(8), Title(fill).
///
/// Status is 6, just wide enough for the "Status" header — the cell content
/// is now only a couple of symbols.
fn table_widths() -> Vec<Constraint> {
    vec![
        Constraint::Length(12),
        Constraint::Length(3),
        Constraint::Length(7),
        Constraint::Length(6),
        Constraint::Length(8),
        Constraint::Fill(1),
    ]
}

/// Derive the display label for the Status column: `●` closed, `□` blocked,
/// `◐` in progress, `○` open.
fn status_label(ticket: &Ticket) -> &'static str {
    if ticket.status == TicketStatus::Closed {
        SYM_CLOSED
    } else if ticket.blocked {
        SYM_BLOCKED
    } else if ticket.status == TicketStatus::InProgress {
        SYM_IN_PROGRESS
    } else {
        SYM_OPEN
    }
}

/// Compute progress values for a ticket.
///
/// Leaf tickets (children_total=0): 0/1 if open, 1/1 if closed.
/// Parent tickets: children_closed/children_total.
pub fn ticket_progress(ticket: &Ticket) -> (u32, u32) {
    if ticket.children_total > 0 {
        (ticket.children_closed, ticket.children_total)
    } else if ticket.status == TicketStatus::Closed {
        (1, 1)
    } else {
        (0, 1)
    }
}

/// Label for the ticket type column.
fn type_label(ticket: &Ticket) -> &'static str {
    match ticket.ticket_type {
        TicketType::Design => "◇ Dsgn",
        TicketType::Reminder => "○ Rmnd",
        TicketType::Task | TicketType::Unknown => "◆ Task",
    }
}

/// Build table row strings from tickets.
fn build_rows(rows: &[TicketListItem]) -> Vec<Vec<String>> {
    rows.iter()
        .map(|row| {
            let t = &row.ticket;
            let (completed, total) = ticket_progress(t);
            vec![
                t.id.clone(),
                t.priority.to_string(),
                type_label(t).to_string(),
                status_label(t).to_string(),
                format!("{completed}/{total}"),
                t.title.clone(),
            ]
        })
        .collect()
}

/// Render the ticket table from the given model slice into the area.
///
/// Returns the scroll offset applied by the underlying ThemedTable.
pub fn render_ticket_table(
    table_model: &TicketTableModel,
    area: Rect,
    buf: &mut Buffer,
    ctx: &TuiContext,
) -> usize {
    if table_model.page_rows().is_empty() {
        let msg = if table_model.tickets.is_empty() {
            "No tickets"
        } else {
            "Loading..."
        };
        render_empty_message(area, buf, ctx, msg);
        return 0;
    }

    let widths = table_widths();
    let rows = build_rows(table_model.page_rows());

    let themed_table = ThemedTable {
        headers: HEADERS.to_vec(),
        rows,
        selected: Some(table_model.selected_row),
        widths,
        page_info: Some(table_model.page_info()),
    };

    themed_table.render(area, buf, ctx)
}

/// Render a centered message (for empty/loading/error states).
fn render_empty_message(area: Rect, buf: &mut Buffer, ctx: &TuiContext, msg: &str) {
    let style = Style::default()
        .fg(ctx.theme.base_content)
        .bg(ctx.theme.base_100);
    Paragraph::new(Line::raw(msg))
        .style(style)
        .render(area, buf);
}

/// Input handler for the ticket table.
///
/// Captures hjkl/arrow keys for navigation, left/right for pagination,
/// and Enter for selection. This handler is reusable: the same instance
/// works on both the ticket list page and the ticket detail children table.
pub struct TicketTableHandler;

impl InputHandler for TicketTableHandler {
    fn handle_key(&self, key: KeyEvent) -> InputResult {
        if key.modifiers != KeyModifiers::NONE {
            return InputResult::Bubble;
        }

        match key.code {
            // Navigation: up
            KeyCode::Char('k') | KeyCode::Up => {
                InputResult::Capture(Msg::Nav(NavMsg::TicketTableNavigate { delta: -1 }))
            }
            // Navigation: down
            KeyCode::Char('j') | KeyCode::Down => {
                InputResult::Capture(Msg::Nav(NavMsg::TicketTableNavigate { delta: 1 }))
            }
            // Pagination: previous page
            KeyCode::Char('h') | KeyCode::Left => {
                InputResult::Capture(Msg::Nav(NavMsg::TicketTablePageLeft))
            }
            // Pagination: next page
            KeyCode::Char('l') | KeyCode::Right => {
                InputResult::Capture(Msg::Nav(NavMsg::TicketTablePageRight))
            }
            // Selection
            KeyCode::Enter => InputResult::Capture(Msg::Nav(NavMsg::TicketTableSelect)),
            _ => InputResult::Bubble,
        }
    }

    fn footer_commands(&self) -> Vec<FooterCommand> {
        vec![
            FooterCommand {
                key_label: "j/k".to_string(),
                description: "Navigate".to_string(),
                common: false,
            },
            FooterCommand {
                key_label: "h/l".to_string(),
                description: "Page".to_string(),
                common: false,
            },
            FooterCommand {
                key_label: "Enter".to_string(),
                description: "Select".to_string(),
                common: false,
            },
        ]
    }

    fn name(&self) -> &str {
        "ticket_table"
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crossterm::event::{KeyCode, KeyEvent, KeyEventKind, KeyEventState, KeyModifiers};

    fn make_key(code: KeyCode, modifiers: KeyModifiers) -> KeyEvent {
        KeyEvent {
            code,
            modifiers,
            kind: KeyEventKind::Press,
            state: KeyEventState::NONE,
        }
    }

    fn plain_key(code: KeyCode) -> KeyEvent {
        make_key(code, KeyModifiers::NONE)
    }

    fn make_ticket(id: &str, title: &str) -> Ticket {
        crate::test_support::ticket(id, title)
    }

    fn make_model_with_tickets(n: usize) -> TicketTableModel {
        TicketTableModel {
            total_count: n as u32,
            selected_row: 0,
            current_page: 0,
            page_size: 20,
            tickets: crate::test_support::rows(n),
        }
    }

    // ── Navigation tests ──────────────────────────────────────────────

    #[test]
    fn navigate_down_increments_selection() {
        let mut m = make_model_with_tickets(5);
        m.navigate_down();
        assert_eq!(m.selected_row, 1);
        m.navigate_down();
        assert_eq!(m.selected_row, 2);
    }

    #[test]
    fn navigate_down_clamps_at_last_row() {
        let mut m = make_model_with_tickets(3);
        m.selected_row = 2;
        m.navigate_down();
        assert_eq!(m.selected_row, 2);
    }

    #[test]
    fn navigate_up_decrements_selection() {
        let mut m = make_model_with_tickets(5);
        m.selected_row = 3;
        m.navigate_up();
        assert_eq!(m.selected_row, 2);
    }

    #[test]
    fn navigate_up_clamps_at_zero() {
        let mut m = make_model_with_tickets(5);
        m.selected_row = 0;
        m.navigate_up();
        assert_eq!(m.selected_row, 0);
    }

    #[test]
    fn navigate_on_empty_is_safe() {
        let mut m = make_model_with_tickets(0);
        m.navigate_down();
        assert_eq!(m.selected_row, 0);
        m.navigate_up();
        assert_eq!(m.selected_row, 0);
    }

    // ── Pagination tests ──────────────────────────────────────────────

    #[test]
    fn page_right_advances_and_resets_selection() {
        let mut m = make_model_with_tickets(5);
        m.page_size = 2;
        m.total_count = 5;
        m.selected_row = 1;
        assert!(m.page_right());
        assert_eq!(m.current_page, 1);
        assert_eq!(m.selected_row, 0);
    }

    #[test]
    fn page_right_clamps_at_last_page() {
        let mut m = make_model_with_tickets(5);
        m.page_size = 5;
        m.total_count = 5;
        m.current_page = 0;
        assert!(!m.page_right());
        assert_eq!(m.current_page, 0);
    }

    #[test]
    fn page_left_decrements_and_resets_selection() {
        let mut m = make_model_with_tickets(5);
        m.page_size = 2;
        m.total_count = 5;
        m.current_page = 2;
        m.selected_row = 1;
        assert!(m.page_left());
        assert_eq!(m.current_page, 1);
        assert_eq!(m.selected_row, 0);
    }

    #[test]
    fn page_left_clamps_at_zero() {
        let mut m = make_model_with_tickets(5);
        m.current_page = 0;
        assert!(!m.page_left());
        assert_eq!(m.current_page, 0);
    }

    #[test]
    fn total_pages_calculation() {
        let mut m = make_model_with_tickets(0);
        m.page_size = 10;
        m.total_count = 0;
        assert_eq!(m.total_pages(), 1);

        m.total_count = 10;
        assert_eq!(m.total_pages(), 1);

        m.total_count = 11;
        assert_eq!(m.total_pages(), 2);

        m.total_count = 20;
        assert_eq!(m.total_pages(), 2);

        m.total_count = 21;
        assert_eq!(m.total_pages(), 3);
    }

    // ── Selection tests ───────────────────────────────────────────────

    #[test]
    fn selected_ticket_returns_correct_ticket() {
        let m = make_model_with_tickets(3);
        let t = m.selected_ticket().unwrap();
        assert_eq!(t.id, "t-0");
    }

    #[test]
    fn selected_ticket_after_navigate() {
        let mut m = make_model_with_tickets(3);
        m.navigate_down();
        m.navigate_down();
        let t = m.selected_ticket().unwrap();
        assert_eq!(t.id, "t-2");
    }

    #[test]
    fn selected_ticket_empty_returns_none() {
        let m = make_model_with_tickets(0);
        assert!(m.selected_ticket().is_none());
    }

    // ── Page size tests ───────────────────────────────────────────────

    #[test]
    fn update_page_size_from_area_height() {
        let mut m = make_model_with_tickets(5);
        m.page_size = 20;
        // area_height 13 -> 13 - 3 chrome = 10 rows
        assert!(m.update_page_size(13));
        assert_eq!(m.page_size, 10);
        assert_eq!(m.current_page, 0);
        assert_eq!(m.selected_row, 0);
    }

    #[test]
    fn update_page_size_no_change_returns_false() {
        let mut m = make_model_with_tickets(5);
        m.page_size = 10;
        assert!(!m.update_page_size(13)); // 13 - 3 = 10, same
    }

    #[test]
    fn update_page_size_zero_area_returns_false() {
        let mut m = make_model_with_tickets(5);
        assert!(!m.update_page_size(0));
        assert!(!m.update_page_size(3)); // 3 - 3 = 0
    }

    // ── Page info string ──────────────────────────────────────────────

    #[test]
    fn page_info_format() {
        let mut m = make_model_with_tickets(0);
        m.page_size = 10;
        m.total_count = 25;
        m.current_page = 1;
        assert_eq!(m.page_info(), "Page 2/3 (25 total)");
    }

    // ── Handler tests ─────────────────────────────────────────────────

    #[test]
    fn handler_captures_j_as_navigate_down() {
        let handler = TicketTableHandler;
        let key = plain_key(KeyCode::Char('j'));
        match handler.handle_key(key) {
            InputResult::Capture(Msg::Nav(NavMsg::TicketTableNavigate { delta: 1 })) => {}
            other => panic!("expected navigate down, got {other:?}"),
        }
    }

    #[test]
    fn handler_captures_k_as_navigate_up() {
        let handler = TicketTableHandler;
        let key = plain_key(KeyCode::Char('k'));
        match handler.handle_key(key) {
            InputResult::Capture(Msg::Nav(NavMsg::TicketTableNavigate { delta: -1 })) => {}
            other => panic!("expected navigate up, got {other:?}"),
        }
    }

    #[test]
    fn handler_captures_arrow_down() {
        let handler = TicketTableHandler;
        let key = plain_key(KeyCode::Down);
        match handler.handle_key(key) {
            InputResult::Capture(Msg::Nav(NavMsg::TicketTableNavigate { delta: 1 })) => {}
            other => panic!("expected navigate down, got {other:?}"),
        }
    }

    #[test]
    fn handler_captures_arrow_up() {
        let handler = TicketTableHandler;
        let key = plain_key(KeyCode::Up);
        match handler.handle_key(key) {
            InputResult::Capture(Msg::Nav(NavMsg::TicketTableNavigate { delta: -1 })) => {}
            other => panic!("expected navigate up, got {other:?}"),
        }
    }

    #[test]
    fn handler_captures_h_as_page_left() {
        let handler = TicketTableHandler;
        let key = plain_key(KeyCode::Char('h'));
        match handler.handle_key(key) {
            InputResult::Capture(Msg::Nav(NavMsg::TicketTablePageLeft)) => {}
            other => panic!("expected page left, got {other:?}"),
        }
    }

    #[test]
    fn handler_captures_l_as_page_right() {
        let handler = TicketTableHandler;
        let key = plain_key(KeyCode::Char('l'));
        match handler.handle_key(key) {
            InputResult::Capture(Msg::Nav(NavMsg::TicketTablePageRight)) => {}
            other => panic!("expected page right, got {other:?}"),
        }
    }

    #[test]
    fn handler_captures_left_arrow_as_page_left() {
        let handler = TicketTableHandler;
        let key = plain_key(KeyCode::Left);
        match handler.handle_key(key) {
            InputResult::Capture(Msg::Nav(NavMsg::TicketTablePageLeft)) => {}
            other => panic!("expected page left, got {other:?}"),
        }
    }

    #[test]
    fn handler_captures_right_arrow_as_page_right() {
        let handler = TicketTableHandler;
        let key = plain_key(KeyCode::Right);
        match handler.handle_key(key) {
            InputResult::Capture(Msg::Nav(NavMsg::TicketTablePageRight)) => {}
            other => panic!("expected page right, got {other:?}"),
        }
    }

    #[test]
    fn handler_captures_enter_as_select() {
        let handler = TicketTableHandler;
        let key = plain_key(KeyCode::Enter);
        match handler.handle_key(key) {
            InputResult::Capture(Msg::Nav(NavMsg::TicketTableSelect)) => {}
            other => panic!("expected select, got {other:?}"),
        }
    }

    #[test]
    fn handler_bubbles_unrecognized_keys() {
        let handler = TicketTableHandler;
        let key = plain_key(KeyCode::Char('x'));
        assert!(matches!(handler.handle_key(key), InputResult::Bubble));
    }

    #[test]
    fn handler_bubbles_modified_keys() {
        let handler = TicketTableHandler;
        let key = make_key(KeyCode::Char('j'), KeyModifiers::CONTROL);
        assert!(matches!(handler.handle_key(key), InputResult::Bubble));
    }

    #[test]
    fn handler_has_footer_commands() {
        let handler = TicketTableHandler;
        let commands = handler.footer_commands();
        assert!(!commands.is_empty());
        assert!(commands.iter().any(|c| c.description == "Navigate"));
        assert!(commands.iter().any(|c| c.description == "Page"));
        assert!(commands.iter().any(|c| c.description == "Select"));
    }

    #[test]
    fn handler_name() {
        let handler = TicketTableHandler;
        assert_eq!(handler.name(), "ticket_table");
    }

    // ── status_label tests ────────────────────────────────────────────

    #[test]
    fn status_label_open_in_progress_closed_blocked() {
        let mut t = make_ticket("ur-001", "test");
        assert_eq!(status_label(&t), "○");
        t.status = TicketStatus::InProgress;
        assert_eq!(status_label(&t), "◐");
        t.blocked = true;
        assert_eq!(status_label(&t), "□");
        t.status = TicketStatus::Closed;
        assert_eq!(status_label(&t), "●");
    }

    // ── ticket_progress tests ─────────────────────────────────────────

    #[test]
    fn progress_leaf_open() {
        let t = make_ticket("ur-001", "test");
        assert_eq!(ticket_progress(&t), (0, 1));
    }

    #[test]
    fn progress_leaf_closed() {
        let mut t = make_ticket("ur-001", "test");
        t.status = TicketStatus::Closed;
        assert_eq!(ticket_progress(&t), (1, 1));
    }

    #[test]
    fn progress_parent() {
        let mut t = make_ticket("ur-001", "test");
        t.children_total = 5;
        t.children_closed = 3;
        assert_eq!(ticket_progress(&t), (3, 5));
    }

    // ── type_label tests ───────────────────────────────────────────────

    #[test]
    fn type_labels() {
        let mut t = make_ticket("ur-001", "test");
        assert_eq!(type_label(&t), "◆ Task");
        t.ticket_type = TicketType::Design;
        assert_eq!(type_label(&t), "◇ Dsgn");
        t.ticket_type = TicketType::Reminder;
        assert_eq!(type_label(&t), "○ Rmnd");
    }

    // ── build_rows tests ──────────────────────────────────────────────

    #[test]
    fn build_rows_produces_correct_columns() {
        let rows = build_rows(&[crate::test_support::row("ur-001", "First ticket")]);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].len(), 6);
        assert_eq!(rows[0][0], "ur-001");
        assert_eq!(rows[0][1], "2");
        assert_eq!(rows[0][2], "◆ Task");
        assert_eq!(rows[0][3], "○");
        assert_eq!(rows[0][4], "0/1");
        assert_eq!(rows[0][5], "First ticket");
    }

    // ── Paging over loaded rows ───────────────────────────────────────

    #[test]
    fn page_rows_and_selection_follow_the_page() {
        let mut m = make_model_with_tickets(25);
        m.page_size = 10;
        assert!(m.page_right());
        assert!(m.page_right());
        assert_eq!(m.page_rows().len(), 5);
        assert_eq!(m.selected_ticket().unwrap().id, "t-20");
        assert_eq!(m.selected_index(), 20);
    }

    #[test]
    fn next_fetch_offset_when_paging_past_loaded_rows() {
        let mut m = make_model_with_tickets(20);
        m.page_size = 10;
        m.total_count = 150;
        assert_eq!(m.next_fetch_offset(), None);
        assert!(m.page_right());
        assert_eq!(m.next_fetch_offset(), None);
        assert!(m.page_right());
        assert_eq!(m.next_fetch_offset(), Some(20));
        m.total_count = 20;
        assert_eq!(m.next_fetch_offset(), None);
    }

    #[test]
    fn apply_page_appends_continuations_and_ignores_gaps() {
        let mut m = TicketTableModel::empty();
        m.apply_page(0, crate::test_support::rows(3), 7);
        assert_eq!(m.tickets.len(), 3);
        m.apply_page(5, crate::test_support::rows(2), 7);
        assert_eq!(m.tickets.len(), 3, "a page that skips rows is ignored");
        m.apply_page(3, crate::test_support::rows(4), 7);
        assert_eq!(m.tickets.len(), 7);
        m.apply_page(0, crate::test_support::rows(1), 1);
        assert_eq!(m.tickets.len(), 1, "offset 0 replaces");
    }
}
