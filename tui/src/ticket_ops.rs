//! Ticket operations: optimistic model changes, the calls that make them,
//! and the results (rollback on failure, refresh on success).

use urukui::api::{Rank, Ticket, TicketStatus};
use urukui::client::ClientError;

use crate::cmd::Cmd;
use crate::components::banner::BannerVariant;
use crate::draft::Draft;
use crate::model::{Model, TicketTableModel};
use crate::msg::{Msg, OverlayMsg, Rollback, TicketOpMsg, TicketOpResult};
use crate::navigation::PageId;
use crate::update::update;

/// The error code the server gives for closing a ticket with open children.
const OPEN_CHILDREN_CODE: &str = "conflict";

/// Start an operation: apply its change to the model at once, show a status
/// message, and return the call (carrying how to undo the change).
pub fn request(model: Model, op: TicketOpMsg) -> (Model, Vec<Cmd>) {
    let status_text = status_text(&op);
    let (mut model, mut cmds) = update(model, Msg::StatusShow(status_text));
    let rollback = apply_optimistic(&mut model, &op);
    cmds.push(Cmd::TicketOp { op, rollback });
    (model, cmds)
}

fn status_text(op: &TicketOpMsg) -> String {
    match op {
        TicketOpMsg::Close { ticket_id } => format!("Closing {ticket_id}..."),
        TicketOpMsg::ForceClose { ticket_id } => format!("Force-closing {ticket_id}..."),
        TicketOpMsg::Open { ticket_id } => format!("Reopening {ticket_id}..."),
        TicketOpMsg::Review { ticket_id } => format!("Marking {ticket_id} in review..."),
        TicketOpMsg::ToVerify { ticket_id } => format!("Marking {ticket_id} to verify..."),
        TicketOpMsg::SetPriority {
            ticket_id,
            priority,
        } => format!("Setting P{priority} on {ticket_id}..."),
        TicketOpMsg::SetType {
            ticket_id,
            ticket_type,
        } => {
            let name = crate::components::type_menu::type_name(*ticket_type);
            format!("Setting type to {name} on {ticket_id}...")
        }
        TicketOpMsg::SetBranch { ticket_id, branch } if branch.is_empty() => {
            format!("Clearing branch on {ticket_id}...")
        }
        TicketOpMsg::SetBranch { ticket_id, branch } => {
            format!("Setting branch to {branch} on {ticket_id}...")
        }
        TicketOpMsg::Create { pending } => format!("Creating ticket in {}...", pending.project),
        TicketOpMsg::UpdateFields { ticket_id, .. } => format!("Updating {ticket_id}..."),
        TicketOpMsg::AddActivity { ticket_id, .. } => format!("Adding activity to {ticket_id}..."),
        TicketOpMsg::Rank { ticket_id, .. } => format!("Moving {ticket_id}..."),
    }
}

/// A change to one ticket.
type Patch = Box<dyn Fn(&mut Ticket)>;

/// Apply an operation's change to every copy of the ticket on screen and
/// return how to undo it.
fn apply_optimistic(model: &mut Model, op: &TicketOpMsg) -> Option<Rollback> {
    let (ticket_id, patch): (&str, Patch) = match op {
        TicketOpMsg::Close { ticket_id } | TicketOpMsg::ForceClose { ticket_id } => {
            (ticket_id, Box::new(|t| t.status = TicketStatus::Closed))
        }
        TicketOpMsg::Open { ticket_id } => (ticket_id, Box::new(|t| t.status = TicketStatus::Open)),
        TicketOpMsg::Review { ticket_id } => {
            (ticket_id, Box::new(|t| t.status = TicketStatus::InReview))
        }
        TicketOpMsg::ToVerify { ticket_id } => {
            (ticket_id, Box::new(|t| t.status = TicketStatus::ToVerify))
        }
        TicketOpMsg::SetPriority {
            ticket_id,
            priority,
        } => {
            let p = *priority;
            (ticket_id, Box::new(move |t| t.priority = p))
        }
        TicketOpMsg::SetType {
            ticket_id,
            ticket_type,
        } => {
            let ty = *ticket_type;
            (ticket_id, Box::new(move |t| t.ticket_type = ty))
        }
        TicketOpMsg::SetBranch { ticket_id, branch } => {
            let b = (!branch.is_empty()).then(|| branch.clone());
            (ticket_id, Box::new(move |t| t.branch = b.clone()))
        }
        TicketOpMsg::Rank { ticket_id, rank } => {
            let other = match rank {
                Rank::Before(o) | Rank::After(o) => o.clone(),
            };
            let table = children_table(model)?;
            swap_rows(table, ticket_id, &other);
            return Some(Rollback::Swap {
                a: ticket_id.clone(),
                b: other,
            });
        }
        TicketOpMsg::Create { .. }
        | TicketOpMsg::UpdateFields { .. }
        | TicketOpMsg::AddActivity { .. } => return None,
    };
    let previous = find_ticket(model, ticket_id)?;
    for_each_copy(model, ticket_id, |t| patch(t));
    Some(Rollback::Ticket(Box::new(previous)))
}

/// Handle a finished operation.
pub fn result(model: Model, r: TicketOpResult) -> (Model, Vec<Cmd>) {
    let (mut model, _) = update(model, Msg::StatusClear);
    match r.result {
        Ok(message) => {
            let refresh = refresh_cmd(&model, &r.op);
            let (model, mut cmds) = match message {
                Some(message) => banner(model, message, BannerVariant::Success),
                None => (model, vec![]),
            };
            cmds.push(refresh);
            (model, cmds)
        }
        Err(err) => {
            if let Some(rollback) = r.rollback {
                undo(&mut model, rollback);
            }
            // The rollback restores a snapshot that may predate later
            // successful ops; refetch so the screen converges on the server.
            let refresh = page_refresh(&model);
            let (model, mut cmds) = failed(model, r.op, err);
            cmds.push(refresh);
            (model, cmds)
        }
    }
}

/// The model change and follow-up for a failed operation. A refused create
/// or edit reopens the action menu on the user's text.
fn failed(model: Model, op: TicketOpMsg, err: ClientError) -> (Model, Vec<Cmd>) {
    match op {
        TicketOpMsg::Close { ticket_id } if is_open_children(&err) => {
            let open_children = find_ticket(&model, &ticket_id)
                .map_or(0, |t| t.children_total.saturating_sub(t.children_closed));
            let msg = OverlayMsg::OpenForceCloseConfirm {
                ticket_id,
                open_children,
            };
            update(model, Msg::Overlay(msg))
        }
        TicketOpMsg::Create { pending } => {
            crate::draft::reject(model, Draft::create(&pending), err.to_string())
        }
        TicketOpMsg::UpdateFields { draft, .. } => {
            crate::draft::reject(model, *draft, err.to_string())
        }
        _ => banner(model, err.to_string(), BannerVariant::Error),
    }
}

fn is_open_children(err: &ClientError) -> bool {
    matches!(err, ClientError::Api(e) if e.code == OPEN_CHILDREN_CODE)
}

fn banner(model: Model, message: String, variant: BannerVariant) -> (Model, Vec<Cmd>) {
    update(model, Msg::BannerShow { message, variant })
}

/// Refetch what the operation may have changed on screen: the open detail
/// page, or the list when a ticket was created or edited.
fn refresh_cmd(model: &Model, op: &TicketOpMsg) -> Cmd {
    match model.navigation_model.current_page() {
        PageId::TicketList
            if !matches!(
                op,
                TicketOpMsg::Create { .. } | TicketOpMsg::UpdateFields { .. }
            ) =>
        {
            Cmd::None
        }
        _ => page_refresh(model),
    }
}

/// Refetch the current page: the open detail and its children, or the list
/// from its first page with the active query.
fn page_refresh(model: &Model) -> Cmd {
    match model.navigation_model.current_page() {
        PageId::TicketDetail { .. } => crate::pages::ticket_detail::build_detail_fetch_cmd(model),
        PageId::TicketList => crate::pages::tickets_list::refetch_first_page(model),
        _ => Cmd::None,
    }
}

fn undo(model: &mut Model, rollback: Rollback) {
    match rollback {
        Rollback::Ticket(previous) => {
            let id = previous.id.clone();
            for_each_copy(model, &id, |t| *t = (*previous).clone());
        }
        Rollback::Swap { a, b } => {
            if let Some(table) = children_table(model) {
                swap_rows(table, &a, &b);
            }
        }
    }
}

/// The ticket as currently shown (list row, child row, or detail).
fn find_ticket(model: &Model, id: &str) -> Option<Ticket> {
    let in_table = |table: &TicketTableModel| {
        table
            .tickets
            .iter()
            .find(|r| r.ticket.id == id)
            .map(|r| r.ticket.clone())
    };
    let detail = model.ticket_detail.as_ref();
    detail
        .and_then(|d| d.data.data())
        .filter(|d| d.detail.ticket.id == id)
        .map(|d| d.detail.ticket.clone())
        .or_else(|| detail.and_then(|d| in_table(&d.children_table)))
        .or_else(|| in_table(&model.ticket_list.table))
}

/// Apply `f` to every copy of ticket `id` in the model.
fn for_each_copy(model: &mut Model, id: &str, f: impl Fn(&mut Ticket)) {
    let in_table = |table: &mut TicketTableModel| {
        for row in table.tickets.iter_mut().filter(|r| r.ticket.id == id) {
            f(&mut row.ticket);
        }
    };
    in_table(&mut model.ticket_list.table);
    if let Some(detail) = model.ticket_detail.as_mut() {
        in_table(&mut detail.children_table);
        if let crate::model::LoadState::Loaded(data) = &mut detail.data
            && data.detail.ticket.id == id
        {
            f(&mut data.detail.ticket);
        }
    }
}

fn children_table(model: &mut Model) -> Option<&mut TicketTableModel> {
    model.ticket_detail.as_mut().map(|d| &mut d.children_table)
}

/// Swap rows `a` and `b`; the selection follows row `a`.
fn swap_rows(table: &mut TicketTableModel, a: &str, b: &str) {
    let pos = |id: &str| table.tickets.iter().position(|r| r.ticket.id == id);
    let (Some(i), Some(j)) = (pos(a), pos(b)) else {
        return;
    };
    table.tickets.swap(i, j);
    if let Some(page) = j.checked_div(table.page_size) {
        table.current_page = page;
        table.selected_row = j - page * table.page_size;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cmd::FetchCmd;
    use crate::model::{ActiveOverlay, LoadState, TicketDetailData, TicketDetailModel};
    use crate::msg::PendingTicket;
    use urukui::api::TicketType;
    use urukui::client::ApiError;

    fn list_model() -> Model {
        let mut model = Model::initial();
        model.ticket_list.data = LoadState::Loaded(());
        model
            .ticket_list
            .table
            .apply_page(0, crate::test_support::rows(3), 3);
        model
    }

    fn detail_model() -> Model {
        let mut model = Model::initial();
        let mut detail = crate::test_support::detail("p-1", "p");
        detail.ticket.children_total = 3;
        let mut table = TicketTableModel::empty();
        table.apply_page(0, crate::test_support::rows(3), 3);
        model.ticket_detail = Some(TicketDetailModel {
            ticket_id: "p-1".into(),
            data: LoadState::Loaded(TicketDetailData { detail }),
            activities: LoadState::NotLoaded,
            children_table: table,
            show_closed: true,
        });
        model
    }

    fn api_err(code: &str) -> ClientError {
        ClientError::Api(ApiError {
            code: code.into(),
            message: "nope".into(),
            status: 409,
        })
    }

    fn take_op(cmds: Vec<Cmd>) -> (TicketOpMsg, Option<Rollback>) {
        cmds.into_iter()
            .find_map(|c| match c {
                Cmd::TicketOp { op, rollback } => Some((op, rollback)),
                _ => None,
            })
            .expect("a TicketOp command")
    }

    fn finish(
        model: Model,
        cmds: Vec<Cmd>,
        result: Result<Option<String>, ClientError>,
    ) -> (Model, Vec<Cmd>) {
        let (op, rollback) = take_op(cmds);
        let r = TicketOpResult {
            op,
            result,
            rollback,
        };
        crate::update::update(model, Msg::TicketOpResult(Box::new(r)))
    }

    fn row_of(model: &Model, i: usize) -> &Ticket {
        &model.ticket_list.table.tickets[i].ticket
    }

    #[test]
    fn priority_applies_at_once_and_rolls_back_on_error() {
        let op = TicketOpMsg::SetPriority {
            ticket_id: "t-1".into(),
            priority: 0,
        };
        let (model, cmds) = request(list_model(), op);
        assert_eq!(row_of(&model, 1).priority, 0);
        assert!(model.status.is_some());
        let (model, _) = finish(model, cmds, Err(api_err("invalid_argument")));
        assert_eq!(row_of(&model, 1).priority, 2);
        assert_eq!(model.banner.unwrap().message, "invalid_argument: nope");
        assert!(model.status.is_none());
    }

    #[test]
    fn priority_success_is_silent_and_keeps_the_change() {
        let op = TicketOpMsg::SetPriority {
            ticket_id: "t-1".into(),
            priority: 4,
        };
        let (model, cmds) = request(list_model(), op);
        let (model, _) = finish(model, cmds, Ok(None));
        assert_eq!(row_of(&model, 1).priority, 4);
        assert!(model.banner.is_none());
    }

    #[test]
    fn type_and_status_and_branch_apply_and_roll_back() {
        let ops = [
            TicketOpMsg::SetType {
                ticket_id: "t-0".into(),
                ticket_type: TicketType::Design,
            },
            TicketOpMsg::Open {
                ticket_id: "t-0".into(),
            },
            TicketOpMsg::SetBranch {
                ticket_id: "t-0".into(),
                branch: "feat".into(),
            },
        ];
        for op in ops {
            let before = row_of(&list_model(), 0).clone();
            let (model, cmds) = request(list_model(), op.clone());
            let (model, _) = finish(model, cmds, Err(api_err("internal")));
            assert_eq!(row_of(&model, 0), &before, "{op:?}");
        }
        let op = TicketOpMsg::SetType {
            ticket_id: "t-0".into(),
            ticket_type: TicketType::Reminder,
        };
        let (model, _) = request(list_model(), op);
        assert_eq!(row_of(&model, 0).ticket_type, TicketType::Reminder);
    }

    #[test]
    fn close_success_shows_banner_and_refreshes_the_detail() {
        let op = TicketOpMsg::Close {
            ticket_id: "t-2".into(),
        };
        let mut model = detail_model();
        model.navigation_model.tab_stacks.insert(
            crate::navigation::TabId::Tickets,
            vec![
                PageId::TicketList,
                PageId::TicketDetail {
                    ticket_id: "p-1".into(),
                },
            ],
        );
        let (model, cmds) = request(model, op);
        let child = &model.ticket_detail.as_ref().unwrap().children_table.tickets[2];
        assert_eq!(child.ticket.status, TicketStatus::Closed);
        let (model, cmds) = finish(model, cmds, Ok(Some("t-2 → closed".into())));
        assert_eq!(model.banner.unwrap().message, "t-2 → closed");
        let Cmd::Batch(fetches) = &cmds[0] else {
            panic!("expected refresh batch, got {cmds:?}");
        };
        assert!(
            fetches
                .iter()
                .any(|c| matches!(c, Cmd::Fetch(FetchCmd::TicketDetail { .. })))
        );
    }

    #[test]
    fn close_refused_for_open_children_asks_then_forces() {
        let op = TicketOpMsg::Close {
            ticket_id: "p-1".into(),
        };
        let (model, cmds) = request(detail_model(), op);
        let (model, _) = finish(model, cmds, Err(api_err("conflict")));
        let status = model.ticket_detail.as_ref().unwrap().data.data().unwrap();
        assert_eq!(
            status.detail.ticket.status,
            TicketStatus::Open,
            "rolled back"
        );
        match &model.active_overlay {
            Some(ActiveOverlay::ForceCloseConfirm {
                ticket_id,
                open_children,
            }) => {
                assert_eq!(ticket_id, "p-1");
                assert_eq!(*open_children, 3);
            }
            other => panic!("expected force-close confirm, got {other:?}"),
        }
        let (model, cmds) =
            crate::update::update(model, Msg::Overlay(OverlayMsg::ForceCloseConfirmYes));
        assert!(model.active_overlay.is_none());
        let (op, _) = take_op(cmds);
        assert!(matches!(op, TicketOpMsg::ForceClose { ref ticket_id } if ticket_id == "p-1"));
    }

    #[test]
    fn rank_swaps_children_and_swaps_back_on_error() {
        let mut model = detail_model();
        model
            .ticket_detail
            .as_mut()
            .unwrap()
            .children_table
            .selected_row = 1;
        let op = TicketOpMsg::Rank {
            ticket_id: "t-1".into(),
            rank: Rank::Before("t-0".into()),
        };
        let (model, cmds) = request(model, op);
        let ids = |m: &Model| -> Vec<String> {
            m.ticket_detail
                .as_ref()
                .unwrap()
                .children_table
                .tickets
                .iter()
                .map(|r| r.ticket.id.clone())
                .collect()
        };
        assert_eq!(ids(&model), ["t-1", "t-0", "t-2"]);
        assert_eq!(
            model
                .ticket_detail
                .as_ref()
                .unwrap()
                .children_table
                .selected_row,
            0
        );
        let (model, _) = finish(model, cmds, Err(api_err("internal")));
        assert_eq!(ids(&model), ["t-0", "t-1", "t-2"]);
        assert!(model.banner.is_some());
    }

    #[test]
    fn failed_create_reopens_the_create_menu() {
        let pending = PendingTicket {
            project: "p".into(),
            title: "T".into(),
            ticket_type: TicketType::Task,
            priority: 2,
            body: String::new(),
            parent: None,
            feature: None,
            branch: None,
        };
        let op = TicketOpMsg::Create {
            pending: pending.clone(),
        };
        let (model, cmds) = request(list_model(), op);
        let (_, rollback) = take_op(cmds);
        assert!(rollback.is_none());
        let r = TicketOpResult {
            op: TicketOpMsg::Create { pending },
            result: Err(api_err("not_found")),
            rollback: None,
        };
        let (model, _) = result(model, r);
        assert!(matches!(
            model.active_overlay,
            Some(ActiveOverlay::CreateActionMenu { .. })
        ));
        assert_eq!(model.banner.unwrap().message, "not_found: nope");
    }

    #[test]
    fn created_ticket_refreshes_the_list() {
        let op = TicketOpMsg::AddActivity {
            ticket_id: "t-0".into(),
            message: "hi".into(),
        };
        let (model, cmds) = request(list_model(), op);
        let (_, cmds2) = finish(model, cmds, Ok(Some("Added activity to t-0".into())));
        assert!(
            cmds2.iter().all(|c| !matches!(c, Cmd::Fetch(_))),
            "activities do not touch the list"
        );
        let r = TicketOpResult {
            op: TicketOpMsg::UpdateFields {
                ticket_id: "t-0".into(),
                update: Box::default(),
                draft: Box::new(edit_draft()),
            },
            result: Ok(Some("Updated t-0".into())),
            rollback: None,
        };
        let (_, cmds) = result(list_model(), r);
        assert!(
            cmds.iter()
                .any(|c| matches!(c, Cmd::Fetch(FetchCmd::QueryTickets { offset: 0, .. })))
        );
    }

    fn edit_draft() -> Draft {
        Draft {
            content: "title: New\n---\n".into(),
            kind: crate::draft::DraftKind::Edit {
                ticket: Box::new(crate::test_support::ticket("t-0", "Old")),
            },
        }
    }

    #[test]
    fn refused_edit_reopens_the_menu_on_the_users_text() {
        let r = TicketOpResult {
            op: TicketOpMsg::UpdateFields {
                ticket_id: "t-0".into(),
                update: Box::default(),
                draft: Box::new(edit_draft()),
            },
            result: Err(api_err("invalid_argument")),
            rollback: None,
        };
        let (model, _) = result(list_model(), r);
        assert_eq!(model.banner.unwrap().message, "invalid_argument: nope");
        match model.active_overlay {
            Some(ActiveOverlay::CreateActionMenu { draft, .. }) => assert_eq!(draft, edit_draft()),
            other => panic!("expected the action menu, got {other:?}"),
        }
    }

    #[test]
    fn a_failure_after_a_later_success_refetches_the_page() {
        let first = TicketOpMsg::SetPriority {
            ticket_id: "t-1".into(),
            priority: 0,
        };
        let (model, first_cmds) = request(list_model(), first);
        let second = TicketOpMsg::SetType {
            ticket_id: "t-1".into(),
            ticket_type: TicketType::Design,
        };
        let (model, second_cmds) = request(model, second);
        let (model, _) = finish(model, second_cmds, Ok(None));
        // The first op's rollback restores a snapshot from before the second.
        let (model, cmds) = finish(model, first_cmds, Err(api_err("internal")));
        assert_eq!(row_of(&model, 1).priority, 2);
        assert!(
            cmds.iter()
                .any(|c| matches!(c, Cmd::Fetch(FetchCmd::QueryTickets { offset: 0, .. }))),
            "{cmds:?}"
        );
    }
}
