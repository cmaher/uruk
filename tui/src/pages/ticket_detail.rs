use crate::model::QUERY_PAGE_LIMIT;
use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use urukui::api::{Rank, Ticket};

use crate::cmd::{Cmd, FetchCmd};
use crate::components::banner::BannerVariant;
use crate::input::{FooterCommand, InputHandler, InputResult};
use crate::model::{InputPurpose, LoadState, Model, TicketDetailModel};
use crate::msg::{GotoTarget, Msg, NavMsg, OverlayMsg, QueryPage, QueryTarget, TicketOpMsg};
use crate::navigation::PageId;

pub use super::ticket_detail_render::render_ticket_detail;

/// Handle ticket detail navigation messages.
///
/// Delegates navigation (up/down/page) to the children TicketTableModel,
/// issues fetch commands when pagination changes, and pushes nested
/// TicketDetail on selection.
pub fn handle_ticket_detail_nav(mut model: Model, nav_msg: NavMsg) -> (Model, Vec<Cmd>) {
    match nav_msg {
        NavMsg::TicketDetailNavigate { delta } => {
            if let Some(ref mut detail) = model.ticket_detail {
                if delta > 0 {
                    detail.children_table.navigate_down();
                } else {
                    detail.children_table.navigate_up();
                }
            }
            (model, vec![])
        }
        NavMsg::TicketDetailPageRight => {
            if let Some(ref mut detail) = model.ticket_detail
                && detail.children_table.page_right()
                && let Some(offset) = detail.children_table.next_fetch_offset()
            {
                let cmd = children_query_cmd(detail, offset, QUERY_PAGE_LIMIT);
                return (model, vec![cmd]);
            }
            (model, vec![])
        }
        NavMsg::TicketDetailPageLeft => {
            if let Some(ref mut detail) = model.ticket_detail {
                detail.children_table.page_left();
            }
            (model, vec![])
        }
        NavMsg::TicketDetailRefresh => {
            if let Some(ref mut detail) = model.ticket_detail {
                detail.data = LoadState::Loading;
            }
            let cmd = build_detail_fetch_cmd(&model);
            (model, vec![cmd])
        }
        NavMsg::TicketDetailSelect => handle_detail_select(model),
        NavMsg::TicketDetailPriority => handle_detail_priority(model),
        NavMsg::TicketDetailType => handle_detail_type(model),
        NavMsg::TicketDetailClose => handle_detail_close(model),
        NavMsg::TicketDetailOpen => handle_detail_open(model),
        NavMsg::TicketDetailReview => handle_detail_review(model),
        NavMsg::TicketDetailToVerify => handle_detail_to_verify(model),
        NavMsg::TicketDetailGoto => handle_detail_goto(model),
        NavMsg::TicketDetailToggleClosed => handle_toggle_closed(model),
        NavMsg::TicketDetailOpenDescription => handle_open_description(model),
        NavMsg::TicketDetailOpenActivities => handle_open_activities(model),
        NavMsg::TicketDetailCreateChild => handle_create_child(model),
        NavMsg::TicketDetailEdit => handle_edit_parent(model),
        NavMsg::TicketDetailBranch => handle_detail_branch(model),
        NavMsg::TicketDetailAddActivity => handle_add_activity(model),
        NavMsg::TicketDetailRank { delta } => handle_rank(model, delta),
        _ => (model, vec![]),
    }
}

/// Build the fetch commands for the ticket detail: the ticket (which
/// carries its activities) and the first page of its children.
pub fn build_detail_fetch_cmd(model: &Model) -> Cmd {
    let Some(ref detail) = model.ticket_detail else {
        return Cmd::None;
    };
    Cmd::batch(vec![
        Cmd::Fetch(FetchCmd::TicketDetail {
            ticket_id: detail.ticket_id.clone(),
        }),
        children_query_cmd(detail, 0, detail.children_table.refresh_limit()),
    ])
}

/// The children table's query, in rank order; closed children only when
/// `show_closed`.
pub fn children_query(ticket_id: &str, show_closed: bool) -> String {
    if show_closed {
        format!("parent:{ticket_id} status:all sort:rank")
    } else {
        format!("parent:{ticket_id} sort:rank")
    }
}

pub fn children_query_cmd(detail: &TicketDetailModel, offset: u32, limit: u32) -> Cmd {
    Cmd::Fetch(FetchCmd::QueryTickets {
        target: QueryTarget::Children {
            ticket_id: detail.ticket_id.clone(),
        },
        q: children_query(&detail.ticket_id, detail.show_closed),
        offset,
        limit,
    })
}

/// Apply one page of a detail page's children. Pages for another ticket or
/// an older filter are stale and ignored; errors go to the banner.
pub fn apply_children_page(
    mut model: Model,
    ticket_id: &str,
    q: &str,
    offset: u32,
    result: Result<QueryPage, String>,
) -> (Model, Vec<Cmd>) {
    let Some(ref mut detail) = model.ticket_detail else {
        return (model, vec![]);
    };
    if detail.ticket_id != ticket_id || children_query(ticket_id, detail.show_closed) != q {
        return (model, vec![]);
    }
    match result {
        Ok((rows, total)) => {
            detail.children_table.apply_page(offset, rows, total);
            (model, vec![])
        }
        Err(message) => crate::update::update(
            model,
            Msg::BannerShow {
                message,
                variant: BannerVariant::Error,
            },
        ),
    }
}

/// Push a nested TicketDetail for the selected child.
fn handle_detail_select(mut model: Model) -> (Model, Vec<Cmd>) {
    let child_id = model
        .ticket_detail
        .as_ref()
        .and_then(|d| d.children_table.selected_ticket())
        .map(|t| t.id.clone());

    if let Some(ticket_id) = child_id {
        let page = PageId::TicketDetail { ticket_id };
        let mut nav = std::mem::replace(
            &mut model.navigation_model,
            crate::navigation::NavigationModel::initial(),
        );
        let cmds = nav.push(page, &mut model);
        model.navigation_model = nav;
        (model, cmds)
    } else {
        (model, vec![])
    }
}

/// Open the priority picker for the selected child.
fn handle_detail_priority(model: Model) -> (Model, Vec<Cmd>) {
    if let Some(ticket) = selected_child(&model) {
        let msg = Msg::Overlay(OverlayMsg::OpenPriorityPicker {
            ticket_id: ticket.id.clone(),
            current_priority: ticket.priority,
        });
        crate::update::update(model, msg)
    } else {
        (model, vec![])
    }
}

/// Open the type menu for the selected child.
fn handle_detail_type(model: Model) -> (Model, Vec<Cmd>) {
    if let Some(ticket) = selected_child(&model) {
        let msg = Msg::Overlay(OverlayMsg::OpenTypeMenu {
            ticket_id: ticket.id.clone(),
            current_type: ticket.ticket_type,
        });
        crate::update::update(model, msg)
    } else {
        (model, vec![])
    }
}

/// Close the selected child, prompting for force close if it has open children.
fn handle_detail_close(model: Model) -> (Model, Vec<Cmd>) {
    if let Some(ticket) = selected_child(&model) {
        let open_children = ticket.children_total.saturating_sub(ticket.children_closed);
        if open_children > 0 {
            let msg = Msg::Overlay(OverlayMsg::OpenForceCloseConfirm {
                ticket_id: ticket.id.clone(),
                open_children,
            });
            crate::update::update(model, msg)
        } else {
            let msg = Msg::TicketOp(TicketOpMsg::Close {
                ticket_id: ticket.id.clone(),
            });
            crate::update::update(model, msg)
        }
    } else {
        (model, vec![])
    }
}

/// Reopen the selected child.
fn handle_detail_open(model: Model) -> (Model, Vec<Cmd>) {
    if let Some(ticket) = selected_child(&model) {
        let msg = Msg::TicketOp(TicketOpMsg::Open {
            ticket_id: ticket.id.clone(),
        });
        crate::update::update(model, msg)
    } else {
        (model, vec![])
    }
}

/// Mark the selected child in review.
fn handle_detail_review(model: Model) -> (Model, Vec<Cmd>) {
    if let Some(ticket) = selected_child(&model) {
        let msg = Msg::TicketOp(TicketOpMsg::Review {
            ticket_id: ticket.id.clone(),
        });
        crate::update::update(model, msg)
    } else {
        (model, vec![])
    }
}

/// Mark the selected child to verify.
fn handle_detail_to_verify(model: Model) -> (Model, Vec<Cmd>) {
    if let Some(ticket) = selected_child(&model) {
        let msg = Msg::TicketOp(TicketOpMsg::ToVerify {
            ticket_id: ticket.id.clone(),
        });
        crate::update::update(model, msg)
    } else {
        (model, vec![])
    }
}

/// Open the goto menu: the selected child, and this ticket's parent,
/// feature and edges.
fn handle_detail_goto(model: Model) -> (Model, Vec<Cmd>) {
    let targets = detail_goto_targets(&model);
    if targets.is_empty() {
        return (model, vec![]);
    }
    let msg = Msg::Overlay(OverlayMsg::OpenGotoMenu { targets });
    crate::update::update(model, msg)
}

/// Toggle show/hide closed children filter.
fn handle_toggle_closed(mut model: Model) -> (Model, Vec<Cmd>) {
    if let Some(ref mut detail) = model.ticket_detail {
        detail.show_closed = !detail.show_closed;
        // The rows belong to the old filter: drop them so no selection
        // carries over.
        detail.children_table.tickets.clear();
        detail.children_table.current_page = 0;
        detail.children_table.selected_row = 0;
        let cmd = children_query_cmd(detail, 0, QUERY_PAGE_LIMIT);
        return (model, vec![cmd]);
    }
    (model, vec![])
}

/// Open the description (body) of the parent ticket.
fn handle_open_description(mut model: Model) -> (Model, Vec<Cmd>) {
    let page = model.ticket_detail.as_ref().and_then(|d| {
        d.data.data().map(|data| {
            let t = &data.detail.ticket;
            PageId::TicketBody {
                ticket_id: t.id.clone(),
                title: t.title.clone(),
                body: t.body.clone(),
            }
        })
    });

    if let Some(page) = page {
        let mut nav = std::mem::replace(
            &mut model.navigation_model,
            crate::navigation::NavigationModel::initial(),
        );
        let cmds = nav.push(page, &mut model);
        model.navigation_model = nav;
        (model, cmds)
    } else {
        (model, vec![])
    }
}

/// Open the activities page for the parent ticket.
fn handle_open_activities(mut model: Model) -> (Model, Vec<Cmd>) {
    let page = model.ticket_detail.as_ref().and_then(|d| {
        d.data.data().map(|data| PageId::TicketActivities {
            ticket_id: data.detail.ticket.id.clone(),
            ticket_title: data.detail.ticket.title.clone(),
        })
    });

    if let Some(page) = page {
        let mut nav = std::mem::replace(
            &mut model.navigation_model,
            crate::navigation::NavigationModel::initial(),
        );
        let cmds = nav.push(page, &mut model);
        model.navigation_model = nav;
        (model, cmds)
    } else {
        (model, vec![])
    }
}

/// Edit this ticket in $EDITOR.
fn handle_edit_parent(model: Model) -> (Model, Vec<Cmd>) {
    let Some(ref detail) = model.ticket_detail else {
        return (model, vec![]);
    };
    let ticket_id = detail.ticket_id.clone();
    crate::create_ticket::start_edit_flow(model, ticket_id)
}

/// Add an activity to this ticket.
fn handle_add_activity(model: Model) -> (Model, Vec<Cmd>) {
    let Some(ref detail) = model.ticket_detail else {
        return (model, vec![]);
    };
    let ticket_id = detail.ticket_id.clone();
    let msg = OverlayMsg::OpenTextInput {
        purpose: InputPurpose::Activity { ticket_id },
        buffer: String::new(),
    };
    crate::update::update(model, Msg::Overlay(msg))
}

/// Move the selected child one place up (`delta < 0`) or down, ranking it
/// before or after its neighbour.
fn handle_rank(model: Model, delta: i32) -> (Model, Vec<Cmd>) {
    let Some(detail) = model.ticket_detail.as_ref() else {
        return (model, vec![]);
    };
    let table = &detail.children_table;
    let i = table.selected_index();
    if i >= table.tickets.len() {
        return (model, vec![]);
    }
    let neighbour = if delta < 0 {
        i.checked_sub(1)
    } else {
        Some(i + 1)
    };
    let Some(other) = neighbour.and_then(|j| table.tickets.get(j)) else {
        return (model, vec![]);
    };
    let other = other.ticket.id.clone();
    let rank = if delta < 0 {
        Rank::Before(other)
    } else {
        Rank::After(other)
    };
    let ticket_id = table.tickets[i].ticket.id.clone();
    crate::update::update(model, Msg::TicketOp(TicketOpMsg::Rank { ticket_id, rank }))
}

/// Create a child ticket of this one.
fn handle_create_child(model: Model) -> (Model, Vec<Cmd>) {
    crate::create_ticket::start_create_child_flow(model)
}

/// Open the branch input overlay for the selected child ticket.
fn handle_detail_branch(model: Model) -> (Model, Vec<Cmd>) {
    if let Some(ticket) = selected_child(&model) {
        let msg = Msg::Overlay(OverlayMsg::OpenTextInput {
            purpose: InputPurpose::Branch {
                ticket_id: ticket.id.clone(),
            },
            buffer: ticket.branch.clone().unwrap_or_default(),
        });
        crate::update::update(model, msg)
    } else {
        (model, vec![])
    }
}

/// Get the currently selected child ticket, if any.
fn selected_child(model: &Model) -> Option<Ticket> {
    model
        .ticket_detail
        .as_ref()
        .and_then(|d| d.children_table.selected_ticket().cloned())
}

fn goto(label: String, screen: &str, id: &str) -> GotoTarget {
    GotoTarget {
        label,
        screen: screen.to_string(),
        id: id.to_string(),
    }
}

/// Goto targets on the detail page: the selected child, then this ticket's
/// parent, feature and edges.
fn detail_goto_targets(model: &Model) -> Vec<GotoTarget> {
    let mut targets = Vec::new();
    if let Some(child) = selected_child(model) {
        targets.push(goto(format!("Child {}", child.id), "ticket", &child.id));
    }
    let Some(data) = model.ticket_detail.as_ref().and_then(|d| d.data.data()) else {
        return targets;
    };
    let t = &data.detail.ticket;
    if let Some(parent) = &t.parent {
        targets.push(goto(format!("Parent {parent}"), "ticket", parent));
    }
    if let Some(feature) = &t.feature {
        targets.push(goto(format!("Feature {feature}"), "feature", feature));
    }
    for e in &data.detail.edges {
        let label = super::ticket_detail_render::edge_label(e.kind, e.direction);
        targets.push(goto(format!("{label} {}", e.other), "ticket", &e.other));
    }
    targets
}

/// Input handler for the ticket detail page.
///
/// Handles ticket-specific actions on children: Branch (B), Create child (C),
/// Open/reopen (O), Priority (P), Type (T), Close (X), reorder (J/K); on this
/// ticket: add activity (A), edit (E), activities (a), description (d); plus
/// toggle-closed (c), goto (g),
/// refresh (r), plus children table navigation (j/k/h/l/Enter).
///
/// This is a root page handler dispatched directly from `dispatch_root_page_key`.
pub struct TicketDetailHandler;

impl InputHandler for TicketDetailHandler {
    fn handle_key(&self, key: KeyEvent) -> InputResult {
        // Children table navigation keys (no modifiers)
        if key.modifiers == KeyModifiers::NONE
            && let Some(msg) = handle_detail_table_key(key.code)
        {
            return InputResult::Capture(msg);
        }

        // Shift+letter operation keys
        if let Some(msg) = handle_detail_operation_key(key) {
            return InputResult::Capture(msg);
        }

        // Lowercase action keys
        if key.modifiers == KeyModifiers::NONE
            && let Some(msg) = handle_detail_action_key(key.code)
        {
            return InputResult::Capture(msg);
        }

        InputResult::Bubble
    }

    fn footer_commands(&self) -> Vec<FooterCommand> {
        vec![
            FooterCommand {
                key_label: "A".to_string(),
                description: "Add activity".to_string(),
                common: false,
            },
            FooterCommand {
                key_label: "B".to_string(),
                description: "Branch".to_string(),
                common: false,
            },
            FooterCommand {
                key_label: "C".to_string(),
                description: "Create child".to_string(),
                common: false,
            },
            FooterCommand {
                key_label: "E".to_string(),
                description: "Edit".to_string(),
                common: false,
            },
            FooterCommand {
                key_label: "J/K".to_string(),
                description: "Reorder".to_string(),
                common: false,
            },
            FooterCommand {
                key_label: "O".to_string(),
                description: "Open".to_string(),
                common: false,
            },
            FooterCommand {
                key_label: "P".to_string(),
                description: "Priority".to_string(),
                common: false,
            },
            FooterCommand {
                key_label: "R".to_string(),
                description: "Review".to_string(),
                common: false,
            },
            FooterCommand {
                key_label: "V".to_string(),
                description: "To verify".to_string(),
                common: false,
            },
            FooterCommand {
                key_label: "T".to_string(),
                description: "Type".to_string(),
                common: false,
            },
            FooterCommand {
                key_label: "X".to_string(),
                description: "Close".to_string(),
                common: false,
            },
            FooterCommand {
                key_label: "a".to_string(),
                description: "Activities".to_string(),
                common: false,
            },
            FooterCommand {
                key_label: "d".to_string(),
                description: "Description".to_string(),
                common: false,
            },
            FooterCommand {
                key_label: "c".to_string(),
                description: "Toggle closed".to_string(),
                common: false,
            },
            FooterCommand {
                key_label: "g".to_string(),
                description: "Goto".to_string(),
                common: false,
            },
            FooterCommand {
                key_label: "r".to_string(),
                description: "Refresh".to_string(),
                common: false,
            },
            FooterCommand {
                key_label: "j/k".to_string(),
                description: "Navigate".to_string(),
                common: true,
            },
            FooterCommand {
                key_label: "h/l".to_string(),
                description: "Page".to_string(),
                common: true,
            },
            FooterCommand {
                key_label: "Enter".to_string(),
                description: "Select".to_string(),
                common: true,
            },
        ]
    }

    fn name(&self) -> &str {
        "ticket_detail"
    }
}

/// Handle children table navigation keys (no modifiers).
fn handle_detail_table_key(code: KeyCode) -> Option<Msg> {
    match code {
        KeyCode::Char('k') | KeyCode::Up => {
            Some(Msg::Nav(NavMsg::TicketDetailNavigate { delta: -1 }))
        }
        KeyCode::Char('j') | KeyCode::Down => {
            Some(Msg::Nav(NavMsg::TicketDetailNavigate { delta: 1 }))
        }
        KeyCode::Char('h') | KeyCode::Left => Some(Msg::Nav(NavMsg::TicketDetailPageLeft)),
        KeyCode::Char('l') | KeyCode::Right => Some(Msg::Nav(NavMsg::TicketDetailPageRight)),
        KeyCode::Char(' ') | KeyCode::Enter => Some(Msg::Nav(NavMsg::TicketDetailSelect)),
        _ => None,
    }
}

/// Handle uppercase letter operation keys for ticket detail actions.
///
/// Matches uppercase characters directly without requiring the SHIFT modifier,
/// since some terminals send uppercase chars without setting the SHIFT flag.
fn handle_detail_operation_key(key: KeyEvent) -> Option<Msg> {
    match key.code {
        KeyCode::Char('B') => Some(Msg::Nav(NavMsg::TicketDetailBranch)),
        KeyCode::Char('C') => Some(Msg::Nav(NavMsg::TicketDetailCreateChild)),
        KeyCode::Char('A') => Some(Msg::Nav(NavMsg::TicketDetailAddActivity)),
        KeyCode::Char('E') => Some(Msg::Nav(NavMsg::TicketDetailEdit)),
        KeyCode::Char('J') => Some(Msg::Nav(NavMsg::TicketDetailRank { delta: 1 })),
        KeyCode::Char('K') => Some(Msg::Nav(NavMsg::TicketDetailRank { delta: -1 })),
        KeyCode::Char('O') => Some(Msg::Nav(NavMsg::TicketDetailOpen)),
        KeyCode::Char('P') => Some(Msg::Nav(NavMsg::TicketDetailPriority)),
        KeyCode::Char('R') => Some(Msg::Nav(NavMsg::TicketDetailReview)),
        KeyCode::Char('V') => Some(Msg::Nav(NavMsg::TicketDetailToVerify)),
        KeyCode::Char('T') => Some(Msg::Nav(NavMsg::TicketDetailType)),
        KeyCode::Char('X') => Some(Msg::Nav(NavMsg::TicketDetailClose)),
        _ => None,
    }
}

/// Handle lowercase action keys for ticket detail.
fn handle_detail_action_key(code: KeyCode) -> Option<Msg> {
    match code {
        KeyCode::Char('a') => Some(Msg::Nav(NavMsg::TicketDetailOpenActivities)),
        KeyCode::Char('d') => Some(Msg::Nav(NavMsg::TicketDetailOpenDescription)),
        KeyCode::Char('c') => Some(Msg::Nav(NavMsg::TicketDetailToggleClosed)),
        KeyCode::Char('g') => Some(Msg::Nav(NavMsg::TicketDetailGoto)),
        KeyCode::Char('r') => Some(Msg::Nav(NavMsg::TicketDetailRefresh)),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::key;

    fn model_with_detail() -> Model {
        use crate::model::{TicketDetailData, TicketTableModel};

        let children = vec![
            crate::test_support::row("ur-child-1", "Child 1"),
            crate::test_support::row("ur-child-2", "Child 2"),
        ];
        let mut table = TicketTableModel::empty();
        table.tickets = children;
        table.total_count = 2;

        let mut model = Model::initial();
        model.ticket_detail = Some(TicketDetailModel {
            ticket_id: "ur-parent".to_string(),
            data: LoadState::Loaded(TicketDetailData {
                detail: crate::test_support::detail("ur-parent", "ur"),
            }),
            activities: LoadState::NotLoaded,
            children_table: table,
            show_closed: false,
        });
        model
    }

    // ── Handler key tests ────────────────────────────────────────────

    #[test]
    fn handler_captures_j_as_navigate_down() {
        let handler = TicketDetailHandler;
        match handler.handle_key(key(KeyCode::Char('j'))) {
            InputResult::Capture(Msg::Nav(NavMsg::TicketDetailNavigate { delta: 1 })) => {}
            other => panic!("expected navigate down, got {other:?}"),
        }
    }

    #[test]
    fn handler_captures_k_as_navigate_up() {
        let handler = TicketDetailHandler;
        match handler.handle_key(key(KeyCode::Char('k'))) {
            InputResult::Capture(Msg::Nav(NavMsg::TicketDetailNavigate { delta: -1 })) => {}
            other => panic!("expected navigate up, got {other:?}"),
        }
    }

    #[test]
    fn handler_captures_enter_as_select() {
        let handler = TicketDetailHandler;
        match handler.handle_key(key(KeyCode::Enter)) {
            InputResult::Capture(Msg::Nav(NavMsg::TicketDetailSelect)) => {}
            other => panic!("expected select, got {other:?}"),
        }
    }

    #[test]
    fn handler_captures_space_as_select() {
        let handler = TicketDetailHandler;
        match handler.handle_key(key(KeyCode::Char(' '))) {
            InputResult::Capture(Msg::Nav(NavMsg::TicketDetailSelect)) => {}
            other => panic!("expected select, got {other:?}"),
        }
    }

    #[test]
    fn handler_captures_c_as_toggle_closed() {
        let handler = TicketDetailHandler;
        match handler.handle_key(key(KeyCode::Char('c'))) {
            InputResult::Capture(Msg::Nav(NavMsg::TicketDetailToggleClosed)) => {}
            other => panic!("expected toggle closed, got {other:?}"),
        }
    }

    #[test]
    fn handler_bubbles_f_key() {
        let handler = TicketDetailHandler;
        assert!(matches!(
            handler.handle_key(key(KeyCode::Char('f'))),
            InputResult::Bubble
        ));
    }

    #[test]
    fn handler_captures_a_as_activities() {
        let handler = TicketDetailHandler;
        match handler.handle_key(key(KeyCode::Char('a'))) {
            InputResult::Capture(Msg::Nav(NavMsg::TicketDetailOpenActivities)) => {}
            other => panic!("expected open activities, got {other:?}"),
        }
    }

    #[test]
    fn handler_captures_d_as_description() {
        let handler = TicketDetailHandler;
        match handler.handle_key(key(KeyCode::Char('d'))) {
            InputResult::Capture(Msg::Nav(NavMsg::TicketDetailOpenDescription)) => {}
            other => panic!("expected open description, got {other:?}"),
        }
    }

    #[test]
    fn handler_captures_shift_p_as_priority() {
        let handler = TicketDetailHandler;
        let key = KeyEvent::new(KeyCode::Char('P'), KeyModifiers::SHIFT);
        match handler.handle_key(key) {
            InputResult::Capture(Msg::Nav(NavMsg::TicketDetailPriority)) => {}
            other => panic!("expected priority, got {other:?}"),
        }
    }

    #[test]
    fn handler_captures_shift_t_as_type() {
        let handler = TicketDetailHandler;
        let key = KeyEvent::new(KeyCode::Char('T'), KeyModifiers::SHIFT);
        match handler.handle_key(key) {
            InputResult::Capture(Msg::Nav(NavMsg::TicketDetailType)) => {}
            other => panic!("expected type, got {other:?}"),
        }
    }

    #[test]
    fn handler_bubbles_unrecognized() {
        let handler = TicketDetailHandler;
        assert!(matches!(
            handler.handle_key(key(KeyCode::Char('z'))),
            InputResult::Bubble
        ));
    }

    #[test]
    fn handler_has_footer_commands() {
        let handler = TicketDetailHandler;
        let cmds = handler.footer_commands();
        assert!(!cmds.is_empty());
        assert!(cmds.iter().any(|c| c.description == "Create child"));
        assert!(cmds.iter().any(|c| c.description == "Priority"));
        assert!(cmds.iter().any(|c| c.description == "Type"));
        assert!(cmds.iter().any(|c| c.description == "Activities"));
        assert!(cmds.iter().any(|c| c.description == "Description"));
        assert!(cmds.iter().any(|c| c.description == "Toggle closed"));
    }

    #[test]
    fn handler_name() {
        let handler = TicketDetailHandler;
        assert_eq!(handler.name(), "ticket_detail");
    }

    // ── Navigation handler tests ─────────────────────────────────────

    #[test]
    fn navigate_down_increments_selection() {
        let model = model_with_detail();
        let (new_model, cmds) =
            handle_ticket_detail_nav(model, NavMsg::TicketDetailNavigate { delta: 1 });
        assert_eq!(
            new_model.ticket_detail.unwrap().children_table.selected_row,
            1
        );
        assert!(cmds.is_empty());
    }

    #[test]
    fn navigate_up_at_zero_stays() {
        let model = model_with_detail();
        let (new_model, cmds) =
            handle_ticket_detail_nav(model, NavMsg::TicketDetailNavigate { delta: -1 });
        assert_eq!(
            new_model.ticket_detail.unwrap().children_table.selected_row,
            0
        );
        assert!(cmds.is_empty());
    }

    #[test]
    fn select_pushes_nested_detail() {
        let model = model_with_detail();
        let (new_model, cmds) = handle_ticket_detail_nav(model, NavMsg::TicketDetailSelect);
        assert_eq!(
            new_model.navigation_model.current_page(),
            &PageId::TicketDetail {
                ticket_id: "ur-child-1".to_string()
            }
        );
        assert!(!cmds.is_empty());
    }

    #[test]
    fn toggle_closed_flips_flag() {
        let model = model_with_detail();
        assert!(!model.ticket_detail.as_ref().unwrap().show_closed);
        let (new_model, cmds) = handle_ticket_detail_nav(model, NavMsg::TicketDetailToggleClosed);
        assert!(new_model.ticket_detail.as_ref().unwrap().show_closed);
        assert!(!cmds.is_empty()); // should issue a re-fetch
    }

    #[test]
    fn toggle_closed_resets_pagination() {
        let mut model = model_with_detail();
        model
            .ticket_detail
            .as_mut()
            .unwrap()
            .children_table
            .current_page = 2;
        model
            .ticket_detail
            .as_mut()
            .unwrap()
            .children_table
            .selected_row = 3;
        let (new_model, _) = handle_ticket_detail_nav(model, NavMsg::TicketDetailToggleClosed);
        let detail = new_model.ticket_detail.unwrap();
        assert_eq!(detail.children_table.current_page, 0);
        assert_eq!(detail.children_table.selected_row, 0);
    }

    fn children_q(cmd: &Cmd) -> Option<String> {
        let Cmd::Batch(cmds) = cmd else { return None };
        cmds.iter().find_map(|c| match c {
            Cmd::Fetch(FetchCmd::QueryTickets {
                target: QueryTarget::Children { .. },
                q,
                ..
            }) => Some(q.clone()),
            _ => None,
        })
    }

    #[test]
    fn children_query_hides_closed_by_flag() {
        let model = model_with_detail();
        let cmd = build_detail_fetch_cmd(&model);
        assert_eq!(children_q(&cmd).unwrap(), "parent:ur-parent sort:rank");
    }

    #[test]
    fn children_query_is_status_all_when_show_closed() {
        let mut model = model_with_detail();
        model.ticket_detail.as_mut().unwrap().show_closed = true;
        let cmd = build_detail_fetch_cmd(&model);
        assert_eq!(
            children_q(&cmd).unwrap(),
            "parent:ur-parent status:all sort:rank"
        );
    }

    #[test]
    fn children_pages_for_stale_filters_are_ignored() {
        let model = model_with_detail();
        let rows = crate::test_support::rows(5);
        let stale = children_query("ur-parent", true);
        let (model, _) = apply_children_page(model, "ur-parent", &stale, 0, Ok((rows.clone(), 5)));
        assert_eq!(
            model
                .ticket_detail
                .as_ref()
                .unwrap()
                .children_table
                .tickets
                .len(),
            2
        );
        let q = children_query("ur-parent", false);
        let (model, _) = apply_children_page(model, "ur-parent", &q, 0, Ok((rows, 5)));
        assert_eq!(model.ticket_detail.unwrap().children_table.tickets.len(), 5);
    }

    fn sent_op(cmds: &[Cmd]) -> Option<&TicketOpMsg> {
        cmds.iter().find_map(|c| match c {
            Cmd::TicketOp { op, .. } => Some(op),
            _ => None,
        })
    }

    #[test]
    fn uppercase_j_k_reorder_and_a_adds_activity() {
        let handler = TicketDetailHandler;
        assert!(matches!(
            handler.handle_key(key(KeyCode::Char('J'))),
            InputResult::Capture(Msg::Nav(NavMsg::TicketDetailRank { delta: 1 }))
        ));
        assert!(matches!(
            handler.handle_key(key(KeyCode::Char('K'))),
            InputResult::Capture(Msg::Nav(NavMsg::TicketDetailRank { delta: -1 }))
        ));
        assert!(matches!(
            handler.handle_key(key(KeyCode::Char('A'))),
            InputResult::Capture(Msg::Nav(NavMsg::TicketDetailAddActivity))
        ));
    }

    #[test]
    fn rank_down_goes_after_the_next_child_and_up_stops_at_the_top() {
        let (model, cmds) =
            handle_ticket_detail_nav(model_with_detail(), NavMsg::TicketDetailRank { delta: 1 });
        assert!(matches!(
            sent_op(&cmds),
            Some(TicketOpMsg::Rank { ticket_id, rank: Rank::After(other) })
                if ticket_id == "ur-child-1" && other == "ur-child-2"
        ));
        let table = &model.ticket_detail.as_ref().unwrap().children_table;
        assert_eq!(table.tickets[1].ticket.id, "ur-child-1", "moved at once");
        assert_eq!(table.selected_row, 1, "selection follows");
        let (_, cmds) =
            handle_ticket_detail_nav(model_with_detail(), NavMsg::TicketDetailRank { delta: -1 });
        assert!(sent_op(&cmds).is_none());
    }

    #[test]
    fn open_reopens_the_selected_child() {
        let (_, cmds) = handle_ticket_detail_nav(model_with_detail(), NavMsg::TicketDetailOpen);
        assert!(matches!(
            sent_op(&cmds),
            Some(TicketOpMsg::Open { ticket_id }) if ticket_id == "ur-child-1"
        ));
    }

    #[test]
    fn shift_v_marks_the_selected_child_to_verify() {
        let msg = handle_detail_operation_key(key(KeyCode::Char('V')));
        assert!(matches!(msg, Some(Msg::Nav(NavMsg::TicketDetailToVerify))));
        let (model, cmds) =
            handle_ticket_detail_nav(model_with_detail(), NavMsg::TicketDetailToVerify);
        assert!(matches!(
            sent_op(&cmds),
            Some(TicketOpMsg::ToVerify { ticket_id }) if ticket_id == "ur-child-1"
        ));
        let child = &model.ticket_detail.as_ref().unwrap().children_table.tickets[0];
        assert_eq!(child.ticket.status, urukui::api::TicketStatus::ToVerify);
    }

    #[test]
    fn shift_r_marks_the_selected_child_in_review() {
        let msg = handle_detail_operation_key(key(KeyCode::Char('R')));
        assert!(matches!(msg, Some(Msg::Nav(NavMsg::TicketDetailReview))));
        let (model, cmds) =
            handle_ticket_detail_nav(model_with_detail(), NavMsg::TicketDetailReview);
        assert!(matches!(
            sent_op(&cmds),
            Some(TicketOpMsg::Review { ticket_id }) if ticket_id == "ur-child-1"
        ));
        let child = &model.ticket_detail.as_ref().unwrap().children_table.tickets[0];
        assert_eq!(child.ticket.status, urukui::api::TicketStatus::InReview);
    }

    #[test]
    fn close_with_open_children_asks_first() {
        let mut model = model_with_detail();
        let child = &mut model.ticket_detail.as_mut().unwrap().children_table.tickets[0];
        child.ticket.children_total = 2;
        let (model, cmds) = handle_ticket_detail_nav(model, NavMsg::TicketDetailClose);
        assert!(sent_op(&cmds).is_none());
        assert!(matches!(
            model.active_overlay,
            Some(crate::model::ActiveOverlay::ForceCloseConfirm {
                open_children: 2,
                ..
            })
        ));
        let (_, cmds) = handle_ticket_detail_nav(model_with_detail(), NavMsg::TicketDetailClose);
        assert!(matches!(sent_op(&cmds), Some(TicketOpMsg::Close { .. })));
    }

    #[test]
    fn edit_fetches_the_ticket_then_add_activity_opens_input() {
        let (_, cmds) = handle_ticket_detail_nav(model_with_detail(), NavMsg::TicketDetailEdit);
        assert!(matches!(
            &cmds[0],
            Cmd::Fetch(FetchCmd::TicketForEdit { ticket_id }) if ticket_id == "ur-parent"
        ));
        let (model, _) =
            handle_ticket_detail_nav(model_with_detail(), NavMsg::TicketDetailAddActivity);
        assert!(matches!(
            model.active_overlay,
            Some(crate::model::ActiveOverlay::TextInput {
                purpose: InputPurpose::Activity { ref ticket_id },
                ..
            }) if ticket_id == "ur-parent"
        ));
    }

    #[test]
    fn goto_offers_child_parent_feature_and_edges() {
        let mut model = model_with_detail();
        if let LoadState::Loaded(data) = &mut model.ticket_detail.as_mut().unwrap().data {
            data.detail.ticket.parent = Some("ur-top".into());
            data.detail.ticket.feature = Some("F-1".into());
            data.detail.edges.push(urukui::api::Edge {
                kind: urukui::api::EdgeKind::Blocks,
                direction: urukui::api::EdgeDirection::Outgoing,
                other: "ur-x".into(),
            });
        }
        let labels: Vec<_> = detail_goto_targets(&model)
            .into_iter()
            .map(|t| (t.label, t.screen))
            .collect();
        assert_eq!(
            labels,
            [
                ("Child ur-child-1".to_string(), "ticket".to_string()),
                ("Parent ur-top".to_string(), "ticket".to_string()),
                ("Feature F-1".to_string(), "feature".to_string()),
                ("blocks ur-x".to_string(), "ticket".to_string()),
            ]
        );
    }
}
