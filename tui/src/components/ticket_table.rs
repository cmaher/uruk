use ratatui::buffer::Buffer;
use ratatui::layout::{Constraint, Rect};
use ratatui::style::Style;
use ratatui::text::Line;
use ratatui::widgets::{Paragraph, Widget};
use urukui::api::{Ticket, TicketListItem, TicketStatus, TicketType};

use crate::cmd::Cmd;
use crate::components::ThemedTable;
use crate::context::TuiContext;
use crate::model::{Model, TicketTableModel};
use crate::msg::{Msg, QueryTarget};

/// Column headers for the ticket table.
const HEADERS: [&str; 6] = ["ID", "P", "Type", "Status", "Progress", "Title"];

/// Unicode symbols for ticket status display.
const SYM_OPEN: &str = "○";
const SYM_IN_PROGRESS: &str = "◐";
const SYM_IN_REVIEW: &str = "◑";
const SYM_TO_VERIFY: &str = "◒";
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
/// `◐` in progress, `◑` in review, `◒` to verify, `○` open.
fn status_label(ticket: &Ticket) -> &'static str {
    if ticket.status == TicketStatus::Closed {
        SYM_CLOSED
    } else if ticket.blocked {
        SYM_BLOCKED
    } else if ticket.status == TicketStatus::InProgress {
        SYM_IN_PROGRESS
    } else if ticket.status == TicketStatus::InReview {
        SYM_IN_REVIEW
    } else if ticket.status == TicketStatus::ToVerify {
        SYM_TO_VERIFY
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

/// Rows of `area` a ticket table can show: less the borders and header.
fn fitting_rows(area: Rect) -> usize {
    usize::from(area.height.saturating_sub(3)).max(1)
}

/// When `target`'s table, drawn in `area`, would show a different number of
/// rows than its page size: the message that resizes it.
pub fn measure(table: &TicketTableModel, area: Rect, target: QueryTarget) -> Option<Msg> {
    let rows = fitting_rows(area);
    (rows != table.page_size).then_some(Msg::TableRows { target, rows })
}

/// Size `target`'s table to `rows` per page; when the page now reaches past
/// the loaded rows, load enough to fill it. Stale targets are ignored.
pub fn set_rows(mut model: Model, target: QueryTarget, rows: usize) -> (Model, Vec<Cmd>) {
    use crate::pages::{feature_detail, ticket_detail, tickets_list};
    let cmd = match &target {
        QueryTarget::List => {
            let table = &mut model.ticket_list.table;
            table.set_page_size(rows);
            let limit = table.fill_limit();
            table
                .next_fetch_offset()
                .map(|offset| tickets_list::list_page_cmd(&model.ticket_list, offset, limit))
        }
        QueryTarget::Children { ticket_id } => match model.ticket_detail.as_mut() {
            Some(detail) if detail.ticket_id == *ticket_id => {
                detail.children_table.set_page_size(rows);
                let table = &detail.children_table;
                let (offset, limit) = (table.next_fetch_offset(), table.fill_limit());
                offset.map(|o| ticket_detail::children_query_cmd(detail, o, limit))
            }
            _ => None,
        },
        QueryTarget::Feature { feature_id } => match model.feature_detail.as_mut() {
            Some(detail) if detail.feature_id == *feature_id => {
                detail.tickets.set_page_size(rows);
                let (offset, limit) = (
                    detail.tickets.next_fetch_offset(),
                    detail.tickets.fill_limit(),
                );
                offset.map(|o| feature_detail::tickets_cmd(feature_id, o, limit))
            }
            _ => None,
        },
    };
    (model, cmd.into_iter().collect())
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

#[cfg(test)]
mod tests {
    use super::*;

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

    // ── Page info string ──────────────────────────────────────────────

    #[test]
    fn page_info_format() {
        let mut m = make_model_with_tickets(0);
        m.page_size = 10;
        m.total_count = 25;
        m.current_page = 1;
        assert_eq!(m.page_info(), "Page 2/3 (25 total)");
    }

    // ── status_label tests ────────────────────────────────────────────

    #[test]
    fn status_label_open_in_progress_closed_blocked() {
        let mut t = make_ticket("ur-001", "test");
        assert_eq!(status_label(&t), "○");
        t.status = TicketStatus::InProgress;
        assert_eq!(status_label(&t), "◐");
        t.status = TicketStatus::InReview;
        assert_eq!(status_label(&t), "◑");
        t.status = TicketStatus::ToVerify;
        assert_eq!(status_label(&t), "◒");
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

    // ── Sizing to the terminal ───────────────────────────────────────

    #[test]
    fn set_page_size_keeps_the_selected_ticket_selected() {
        let mut m = make_model_with_tickets(100);
        m.page_size = 10;
        m.current_page = 4;
        m.selected_row = 7;
        m.set_page_size(30);
        assert_eq!((m.current_page, m.selected_row), (1, 17));
        assert_eq!(m.selected_ticket().unwrap().id, "t-47");
        m.set_page_size(0);
        assert_eq!(m.page_size, 1, "at least one row");
        assert_eq!(m.selected_ticket().unwrap().id, "t-47");
    }

    #[test]
    fn set_page_size_never_starts_a_page_past_the_loaded_rows() {
        let mut m = make_model_with_tickets(0);
        m.current_page = 3;
        m.set_page_size(7);
        assert_eq!((m.current_page, m.selected_row), (0, 0));
    }

    #[test]
    fn set_rows_loads_the_rest_of_a_page_that_reaches_past_the_loaded_rows() {
        let mut model = Model::initial();
        let table = &mut model.ticket_list.table;
        table.apply_page(0, crate::test_support::rows(100), 400);
        table.current_page = 4; // rows 80..99, t-95 selected
        table.selected_row = 15;
        let (model, cmds) = set_rows(model, QueryTarget::List, 30);
        let table = &model.ticket_list.table;
        assert_eq!(table.selected_ticket().unwrap().id, "t-95");
        assert!(matches!(
            cmds.as_slice(),
            [Cmd::Fetch(crate::cmd::FetchCmd::QueryTickets {
                offset: 100,
                ..
            })]
        ));
        let (_, cmds) = set_rows(model, QueryTarget::List, 10);
        assert!(cmds.is_empty(), "the page is loaded");
    }

    #[test]
    fn set_rows_ignores_a_table_no_longer_shown() {
        let model = Model::initial();
        let target = QueryTarget::Children {
            ticket_id: "gone".into(),
        };
        let (model, cmds) = set_rows(model, target, 5);
        assert!(cmds.is_empty());
        assert!(model.ticket_detail.is_none());
    }

    /// An 80x260 terminal: a 253-row page over 100 loaded rows asks for the
    /// 153 missing ones, and ends fully loaded.
    #[test]
    fn set_rows_loads_enough_to_fill_a_tall_page() {
        let mut model = Model::initial();
        let table = &mut model.ticket_list.table;
        table.apply_page(0, crate::test_support::rows(100), 400);
        let (model, cmds) = set_rows(model, QueryTarget::List, 253);
        let [Cmd::Fetch(crate::cmd::FetchCmd::QueryTickets { offset, limit, .. })] =
            cmds.as_slice()
        else {
            panic!("expected one query, got {cmds:?}");
        };
        assert_eq!((*offset, *limit), (100, 153));
        let mut table = model.ticket_list.table;
        let more = crate::test_support::rows(253).split_off(100);
        table.apply_page(100, more, 400);
        assert_eq!(table.page_rows().len(), 253);
        assert_eq!(table.next_fetch_offset(), None);
    }
}
