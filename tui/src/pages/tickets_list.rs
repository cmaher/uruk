use crate::model::QUERY_PAGE_LIMIT;
use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use ratatui::buffer::Buffer;
use ratatui::layout::{Constraint, Layout, Rect};
use ratatui::style::Style;
use ratatui::text::{Line, Span};
use ratatui::widgets::{Paragraph, Widget};
use urukui::api::View;

use crate::cmd::{Cmd, FetchCmd};
use crate::components::banner::BannerVariant;
use crate::components::ticket_table::{measure, render_ticket_table};
use crate::context::TuiContext;
use crate::input::{FooterCommand, InputHandler, InputResult};
use crate::model::{InputPurpose, LoadState, Model, TicketListModel};
use crate::model::{RequestedQuery, names_project, scoped_query};
use crate::msg::{GotoTarget, Msg, NavMsg, OverlayMsg, QueryPage, QueryTarget, TicketOpMsg};
use crate::navigation::PageId;

/// Render the tickets list page into the given content area: a one-line
/// header naming the view and query, then the ticket table. Returns the
/// table's resize when its page size does not fit the area.
pub fn render_tickets_list(
    area: Rect,
    buf: &mut Buffer,
    ctx: &TuiContext,
    model: &Model,
) -> Option<Msg> {
    let list = &model.ticket_list;
    if let LoadState::Error(msg) = &list.views {
        render_message(area, buf, ctx, &format!("Error: {msg}"));
        return None;
    }
    let chunks = Layout::vertical([Constraint::Length(1), Constraint::Fill(1)]).split(area);
    render_query_header(chunks[0], buf, ctx, model);
    match &list.data {
        LoadState::Loaded(()) => {
            render_ticket_table(&list.table, chunks[1], buf, ctx);
        }
        LoadState::Error(msg) => render_message(chunks[1], buf, ctx, &format!("Error: {msg}")),
        LoadState::NotLoaded | LoadState::Loading => {
            render_message(chunks[1], buf, ctx, "Loading...");
        }
    }
    measure(&list.table, chunks[1], QueryTarget::List)
}

/// The header line: the scope, the active view's name (with `*` when the
/// working query differs from it) and the working query.
fn render_query_header(area: Rect, buf: &mut Buffer, ctx: &TuiContext, model: &Model) {
    let list = &model.ticket_list;
    let name = list
        .active_view
        .as_ref()
        .map_or("Query", |v| v.name.as_str());
    let scope = match scope_label(model) {
        Some(label) => format!("{label} ▸ "),
        None => String::new(),
    };
    let marker = if list.is_modified() { "*" } else { "" };
    let query = if list.query.is_empty() {
        "(open, in-progress and in-review tickets)"
    } else {
        list.query.as_str()
    };
    let line = Line::from(vec![
        Span::styled(
            format!("{scope}{name}{marker}  "),
            Style::default().fg(ctx.theme.accent),
        ),
        Span::styled(
            query.to_string(),
            Style::default().fg(ctx.theme.neutral_content),
        ),
    ]);
    Paragraph::new(line).render(area, buf);
}

/// The list's scope for the header: its project, `all` when unscoped inside
/// a project, nothing outside one or when the query names a project.
fn scope_label(model: &Model) -> Option<&str> {
    let list = &model.ticket_list;
    if names_project(&list.query) {
        return None;
    }
    match (&list.scope, &model.default_project) {
        (Some(key), _) => Some(key),
        (None, Some(_)) => Some("all"),
        (None, None) => None,
    }
}

/// Render a centered message for loading/error states.
fn render_message(area: Rect, buf: &mut Buffer, ctx: &TuiContext, msg: &str) {
    let style = Style::default()
        .fg(ctx.theme.base_content)
        .bg(ctx.theme.base_100);
    Paragraph::new(Line::raw(msg))
        .style(style)
        .render(area, buf);
}

/// Handle ticket table navigation messages for the ticket list page.
///
/// Delegates navigation (up/down/page) to the TicketTableModel, loads the
/// next server page when paging past the loaded rows, and pushes
/// TicketDetail on selection.
pub fn handle_ticket_table_nav(mut model: Model, nav_msg: NavMsg) -> (Model, Vec<Cmd>) {
    match nav_msg {
        NavMsg::TicketTableNavigate { delta } => {
            if delta > 0 {
                model.ticket_list.table.navigate_down();
            } else {
                model.ticket_list.table.navigate_up();
            }
            (model, vec![])
        }
        NavMsg::TicketTablePageRight => {
            let table = &mut model.ticket_list.table;
            let cmds = match table.page_right().then(|| table.next_fetch_offset()) {
                Some(Some(offset)) => {
                    vec![list_page_cmd(&model.ticket_list, offset, QUERY_PAGE_LIMIT)]
                }
                _ => vec![],
            };
            (model, cmds)
        }
        NavMsg::TicketTablePageLeft => {
            model.ticket_list.table.page_left();
            (model, vec![])
        }
        NavMsg::TicketListRefresh => {
            if !model.ticket_list.views.is_loaded() {
                let cmd = start_ticket_list_fetch(&mut model);
                return (model, vec![cmd]);
            }
            let query = model.ticket_list.query.clone();
            let cmd = run_query(&mut model, query);
            (model, vec![Cmd::Fetch(FetchCmd::Views), cmd])
        }
        NavMsg::TicketListPickView => {
            crate::update::update(model, Msg::Overlay(OverlayMsg::OpenViewPicker))
        }
        NavMsg::TicketListPickProject => {
            crate::update::update(model, Msg::Overlay(OverlayMsg::OpenScopePicker))
        }
        NavMsg::TicketListEditQuery => {
            let msg = OverlayMsg::OpenTextInput {
                purpose: InputPurpose::Query,
                buffer: model.ticket_list.query.clone(),
            };
            crate::update::update(model, Msg::Overlay(msg))
        }
        NavMsg::TicketTableSelect => handle_select(model),
        NavMsg::TicketListPriority => handle_priority(model),
        NavMsg::TicketListType => handle_type(model),
        NavMsg::TicketListClose => handle_close(model),
        NavMsg::TicketListOpen => handle_open(model),
        NavMsg::TicketListReview => handle_review(model),
        NavMsg::TicketListToVerify => handle_to_verify(model),
        NavMsg::TicketListGoto => handle_goto(model),
        NavMsg::TicketListCreate => crate::create_ticket::start_create_flow(model),
        NavMsg::TicketListEdit => handle_edit(model),
        _ => (model, vec![]),
    }
}

/// The page-init fetch: load the views first; once they are loaded, rerun
/// the working query from the first page.
pub fn start_ticket_list_fetch(model: &mut Model) -> Cmd {
    match &model.ticket_list.views {
        // The startup request (restored state) is on its way.
        LoadState::Loaded(_)
            if model.ticket_list.requested.is_some() && !model.ticket_list.data.is_loaded() =>
        {
            Cmd::None
        }
        LoadState::Loaded(views) => {
            let list = &model.ticket_list;
            let untouched = list.active_view.is_none() && list.query.is_empty();
            if untouched
                && !list.data.is_loaded()
                && let Some(first) = views.first().cloned()
            {
                return select_view(model, first);
            }
            let query = model.ticket_list.query.clone();
            run_query(model, query)
        }
        LoadState::Loading => Cmd::None,
        LoadState::NotLoaded | LoadState::Error(_) => {
            model.ticket_list.views = LoadState::Loading;
            Cmd::Fetch(FetchCmd::Views)
        }
    }
}

/// Fetch the first page of `query`. It becomes the active query (and the
/// table's rows) only when the server answers it successfully.
pub fn run_query(model: &mut Model, query: String) -> Cmd {
    let scope = model.ticket_list.pending_scope();
    request_query(model, query, None, scope, None)
}

/// Switch to `view` and run its query; the view becomes active with it.
pub fn select_view(model: &mut Model, view: View) -> Cmd {
    let query = view.query.clone();
    let scope = model.ticket_list.pending_scope();
    request_query(model, query, Some(view), scope, None)
}

/// The first request: the launch directory's restored state (or the
/// default). A rejected restored query falls back to its view's.
pub fn restore(model: &mut Model, restored: crate::state::Restored) -> Cmd {
    let crate::state::Restored {
        scope,
        view,
        query,
        fallback,
    } = restored;
    model.ticket_list.scope.clone_from(&scope);
    request_query(model, query, view, scope, fallback)
}

/// A project picked with `p`: rerun from the first page scoped to it
/// (`None`: all projects). A pending request (a `/` query, a view switch, the
/// restored state) is rerun with its query, view and fallback; otherwise the
/// active query.
pub fn pick_scope(mut model: Model, scope: Option<String>) -> (Model, Vec<Cmd>) {
    let list = &model.ticket_list;
    let (query, view, fallback) = match &list.requested {
        Some(r) => (r.query.clone(), r.view.clone(), r.fallback.clone()),
        None => (list.query.clone(), None, None),
    };
    let cmd = request_query(&mut model, query, view, scope, fallback);
    (model, vec![cmd])
}

fn request_query(
    model: &mut Model,
    query: String,
    view: Option<View>,
    scope: Option<String>,
    fallback: Option<String>,
) -> Cmd {
    let list = &mut model.ticket_list;
    if !list.data.is_loaded() {
        list.data = LoadState::Loading;
    }
    let sent = scoped_query(&query, scope.as_deref());
    let cmd = list_query_cmd(&sent, 0, QUERY_PAGE_LIMIT);
    list.requested = Some(RequestedQuery {
        query,
        view,
        scope,
        sent,
        fallback,
    });
    cmd
}

/// Reload every loaded row of the list in one call (after an edit or a
/// live change), so the page shown stays filled.
pub fn refetch_first_page(model: &Model) -> Cmd {
    let list = &model.ticket_list;
    list_page_cmd(list, 0, list.table.refresh_limit())
}

/// A page of the active query, scoped as it is.
pub fn list_page_cmd(list: &TicketListModel, offset: u32, limit: u32) -> Cmd {
    list_query_cmd(&list.sent_query(), offset, limit)
}

fn list_query_cmd(q: &str, offset: u32, limit: u32) -> Cmd {
    Cmd::Fetch(FetchCmd::QueryTickets {
        target: QueryTarget::List,
        q: q.to_string(),
        offset,
        limit,
    })
}

/// Store the saved views, sorted by rank.
pub fn set_views(model: &mut Model, mut views: Vec<View>) {
    views.sort_by(|a, b| a.rank.cmp(&b.rank));
    model.ticket_list.views = LoadState::Loaded(views);
}

/// Apply fetched views. The first load starts on the first view by rank;
/// later loads follow the active view (see [`follow_active_view`]).
pub fn apply_views(mut model: Model, result: Result<Vec<View>, String>) -> (Model, Vec<Cmd>) {
    match result {
        Ok(views) => {
            let first_load = !model.ticket_list.views.is_loaded();
            set_views(&mut model, views);
            let cmd = if first_load {
                start_ticket_list_fetch(&mut model)
            } else {
                follow_active_view(&mut model)
            };
            (model, vec![cmd])
        }
        Err(e) => {
            if !model.ticket_list.views.is_loaded() {
                model.ticket_list.views = LoadState::Error(e.clone());
            }
            show_error(model, e)
        }
    }
}

/// After the views change elsewhere: an active view whose query changed
/// re-runs when the working query is still its old one (unmodified); a
/// modified working query keeps its rows. An active view that is gone
/// switches to the first view by rank.
fn follow_active_view(model: &mut Model) -> Cmd {
    let list = &mut model.ticket_list;
    let Some(old) = list.active_view.take() else {
        return Cmd::None;
    };
    let views = list.views.data().map_or(&[][..], Vec::as_slice);
    match views.iter().find(|v| v.id == old.id).cloned() {
        // Active until its new query answers (a failure keeps the old rows).
        Some(view) if view.query != old.query && list.query == old.query => {
            list.active_view = Some(old);
            select_view(model, view)
        }
        Some(view) => {
            list.active_view = Some(view);
            Cmd::None
        }
        None => match views.first().cloned() {
            Some(first) => select_view(model, first),
            None => Cmd::None,
        },
    }
}

/// Apply one page of the list query (`q` as sent, scope term included). The
/// first page of the requested query makes it and its scope active; a page
/// of the active query (paging) is added. Other answers are stale and ignored. A failed query leaves the active query,
/// rows and selection as they were and puts the server's error in the banner.
pub fn apply_query_page(
    mut model: Model,
    q: String,
    offset: u32,
    result: Result<QueryPage, String>,
) -> (Model, Vec<Cmd>) {
    let list = &mut model.ticket_list;
    let answers_request = offset == 0 && list.requested.as_ref().is_some_and(|r| r.sent == q);
    if answers_request {
        let requested = list.requested.take().expect("checked above");
        match (&result, requested.fallback) {
            (Ok(_), _) => {
                list.query = requested.query;
                list.scope = requested.scope;
                if let Some(view) = requested.view {
                    list.active_view = Some(view);
                }
                // The rows belong to the old query: drop them so no selection
                // carries over.
                list.table.tickets.clear();
                list.table.current_page = 0;
                list.table.selected_row = 0;
            }
            (Err(e), Some(fallback)) => {
                let e = e.clone();
                let (view, scope) = (requested.view, requested.scope);
                let cmd = request_query(&mut model, fallback, view, scope, None);
                let (model, mut cmds) = show_error(model, e);
                cmds.push(cmd);
                return (model, cmds);
            }
            (Err(_), None) => {}
        }
    } else if q != list.sent_query() {
        return (model, vec![]);
    }
    match result {
        Ok((rows, total)) => {
            let list = &mut model.ticket_list;
            list.table.apply_page(offset, rows, total);
            list.data = LoadState::Loaded(());
            let save = if answers_request {
                save_cmd(list)
            } else {
                None
            };
            (model, save.into_iter().collect())
        }
        Err(e) => {
            if !model.ticket_list.data.is_loaded() {
                model.ticket_list.data = LoadState::Error(e.clone());
            }
            show_error(model, e)
        }
    }
}

/// Save the launch directory's state when the scope, view or query moved
/// from what was last saved (never when no state is kept).
fn save_cmd(list: &mut TicketListModel) -> Option<Cmd> {
    let saved = list.saved.as_mut()?;
    let now = crate::state::DirState {
        project: list.scope.clone(),
        view: list.active_view.as_ref().map(|v| v.id.clone()),
        query: list.query.clone(),
    };
    if *saved == now {
        return None;
    }
    *saved = now.clone();
    Some(Cmd::SaveState(now))
}

fn show_error(model: Model, message: String) -> (Model, Vec<Cmd>) {
    crate::update::update(
        model,
        Msg::BannerShow {
            message,
            variant: BannerVariant::Error,
        },
    )
}

/// Push TicketDetail for the selected ticket.
fn handle_select(mut model: Model) -> (Model, Vec<Cmd>) {
    if let Some(ticket) = model.ticket_list.table.selected_ticket() {
        let ticket_id = ticket.id.clone();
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

/// Open the priority picker for the selected ticket.
fn handle_priority(model: Model) -> (Model, Vec<Cmd>) {
    if let Some(ticket) = model.ticket_list.table.selected_ticket() {
        let msg = Msg::Overlay(OverlayMsg::OpenPriorityPicker {
            ticket_id: ticket.id.clone(),
            current_priority: ticket.priority,
        });
        crate::update::update(model, msg)
    } else {
        (model, vec![])
    }
}

/// Open the type menu for the selected ticket.
fn handle_type(model: Model) -> (Model, Vec<Cmd>) {
    if let Some(ticket) = model.ticket_list.table.selected_ticket() {
        let msg = Msg::Overlay(OverlayMsg::OpenTypeMenu {
            ticket_id: ticket.id.clone(),
            current_type: ticket.ticket_type,
        });
        crate::update::update(model, msg)
    } else {
        (model, vec![])
    }
}

/// Close the selected ticket, prompting for force close if it has open children.
fn handle_close(model: Model) -> (Model, Vec<Cmd>) {
    if let Some(ticket) = model.ticket_list.table.selected_ticket() {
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

/// Re-open the selected ticket (set status back to "open").
fn handle_open(model: Model) -> (Model, Vec<Cmd>) {
    if let Some(ticket) = model.ticket_list.table.selected_ticket() {
        let msg = Msg::TicketOp(TicketOpMsg::Open {
            ticket_id: ticket.id.clone(),
        });
        crate::update::update(model, msg)
    } else {
        (model, vec![])
    }
}

/// Mark the selected ticket in review.
fn handle_review(model: Model) -> (Model, Vec<Cmd>) {
    if let Some(ticket) = model.ticket_list.table.selected_ticket() {
        let msg = Msg::TicketOp(TicketOpMsg::Review {
            ticket_id: ticket.id.clone(),
        });
        crate::update::update(model, msg)
    } else {
        (model, vec![])
    }
}

/// Mark the selected ticket to verify.
fn handle_to_verify(model: Model) -> (Model, Vec<Cmd>) {
    if let Some(ticket) = model.ticket_list.table.selected_ticket() {
        let msg = Msg::TicketOp(TicketOpMsg::ToVerify {
            ticket_id: ticket.id.clone(),
        });
        crate::update::update(model, msg)
    } else {
        (model, vec![])
    }
}

/// Edit the selected ticket in $EDITOR.
fn handle_edit(model: Model) -> (Model, Vec<Cmd>) {
    if let Some(ticket) = model.ticket_list.table.selected_ticket() {
        let ticket_id = ticket.id.clone();
        crate::create_ticket::start_edit_flow(model, ticket_id)
    } else {
        (model, vec![])
    }
}

/// Open the goto menu for the selected ticket.
fn handle_goto(model: Model) -> (Model, Vec<Cmd>) {
    if let Some(ticket) = model.ticket_list.table.selected_ticket() {
        let targets = build_ticket_goto_targets(ticket);
        let msg = Msg::Overlay(OverlayMsg::OpenGotoMenu { targets });
        crate::update::update(model, msg)
    } else {
        (model, vec![])
    }
}

/// Input handler for the tickets list page.
///
/// Handles ticket-specific actions: Create (C), Edit (E), Open/reopen (O),
/// Priority (P), Type (T), Close (X), Goto (g), Project scope (p),
/// Refresh (r), Views (v), Query (/),
/// plus TicketTable navigation (j/k/h/l/Enter).
///
/// This is a root page handler: it is not pushed onto the input stack but
/// dispatched directly from `dispatch_root_page_key` when the current page
/// is TicketList.
pub struct TicketListHandler;

impl InputHandler for TicketListHandler {
    fn handle_key(&self, key: KeyEvent) -> InputResult {
        // TicketTable navigation keys first (no modifiers)
        if key.modifiers == KeyModifiers::NONE
            && let Some(msg) = handle_table_key(key.code)
        {
            return InputResult::Capture(msg);
        }

        // Ticket operation keys (Shift + letter)
        if let Some(msg) = handle_operation_key(key) {
            return InputResult::Capture(msg);
        }

        // Lowercase action keys
        if key.modifiers == KeyModifiers::NONE
            && let Some(msg) = handle_action_key(key.code)
        {
            return InputResult::Capture(msg);
        }

        InputResult::Bubble
    }

    fn footer_commands(&self) -> Vec<FooterCommand> {
        vec![
            // Capitals alphabetical
            FooterCommand {
                key_label: "C".to_string(),
                description: "Create".to_string(),
                common: false,
            },
            FooterCommand {
                key_label: "E".to_string(),
                description: "Edit".to_string(),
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
            // Lowercase alphabetical
            FooterCommand {
                key_label: "g".to_string(),
                description: "Goto".to_string(),
                common: false,
            },
            FooterCommand {
                key_label: "p".to_string(),
                description: "Project".to_string(),
                common: false,
            },
            FooterCommand {
                key_label: "r".to_string(),
                description: "Refresh".to_string(),
                common: false,
            },
            FooterCommand {
                key_label: "v".to_string(),
                description: "Views".to_string(),
                common: false,
            },
            // Symbols
            FooterCommand {
                key_label: "Space".to_string(),
                description: "Details".to_string(),
                common: false,
            },
            FooterCommand {
                key_label: "/".to_string(),
                description: "Query".to_string(),
                common: false,
            },
            // Common (right side)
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
        "ticket_list"
    }
}

/// Handle TicketTable navigation keys (no modifiers).
fn handle_table_key(code: KeyCode) -> Option<Msg> {
    match code {
        KeyCode::Char('k') | KeyCode::Up => {
            Some(Msg::Nav(NavMsg::TicketTableNavigate { delta: -1 }))
        }
        KeyCode::Char('j') | KeyCode::Down => {
            Some(Msg::Nav(NavMsg::TicketTableNavigate { delta: 1 }))
        }
        KeyCode::Char('h') | KeyCode::Left => Some(Msg::Nav(NavMsg::TicketTablePageLeft)),
        KeyCode::Char('l') | KeyCode::Right => Some(Msg::Nav(NavMsg::TicketTablePageRight)),
        KeyCode::Char(' ') | KeyCode::Enter => Some(Msg::Nav(NavMsg::TicketTableSelect)),
        _ => None,
    }
}

/// Handle uppercase letter operation keys for ticket actions.
///
/// Matches uppercase characters directly without requiring the SHIFT modifier,
/// since some terminals send uppercase chars without setting the SHIFT flag.
fn handle_operation_key(key: KeyEvent) -> Option<Msg> {
    match key.code {
        KeyCode::Char('P') => Some(Msg::Nav(NavMsg::TicketListPriority)),
        KeyCode::Char('T') => Some(Msg::Nav(NavMsg::TicketListType)),
        KeyCode::Char('X') => Some(Msg::Nav(NavMsg::TicketListClose)),
        KeyCode::Char('O') => Some(Msg::Nav(NavMsg::TicketListOpen)),
        KeyCode::Char('R') => Some(Msg::Nav(NavMsg::TicketListReview)),
        KeyCode::Char('V') => Some(Msg::Nav(NavMsg::TicketListToVerify)),
        KeyCode::Char('E') => Some(Msg::Nav(NavMsg::TicketListEdit)),
        KeyCode::Char('C') => Some(Msg::Nav(NavMsg::TicketListCreate)),
        _ => None,
    }
}

/// Handle lowercase action keys.
fn handle_action_key(code: KeyCode) -> Option<Msg> {
    match code {
        KeyCode::Char('r') => Some(Msg::Nav(NavMsg::TicketListRefresh)),
        KeyCode::Char('g') => Some(Msg::Nav(NavMsg::TicketListGoto)),
        KeyCode::Char('v') => Some(Msg::Nav(NavMsg::TicketListPickView)),
        KeyCode::Char('/') => Some(Msg::Nav(NavMsg::TicketListEditQuery)),
        KeyCode::Char('p') => Some(Msg::Nav(NavMsg::TicketListPickProject)),
        _ => None,
    }
}

/// Goto targets for the selected ticket: its detail, parent and feature.
pub fn build_ticket_goto_targets(ticket: &urukui::api::Ticket) -> Vec<GotoTarget> {
    let target = |label: String, screen: &str, id: &str| GotoTarget {
        label,
        screen: screen.to_string(),
        id: id.to_string(),
    };
    let mut targets = vec![target("Ticket Detail".to_string(), "ticket", &ticket.id)];
    if let Some(parent) = &ticket.parent {
        targets.push(target(format!("Parent {parent}"), "ticket", parent));
    }
    if let Some(feature) = &ticket.feature {
        targets.push(target(format!("Feature {feature}"), "feature", feature));
    }
    targets
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cmd::FetchCmd;
    use crate::msg::DataMsg;
    use crate::test_support::key;
    use crate::test_support::{row, view};

    // ── Handler key tests ────────────────────────────────────────────

    #[test]
    fn handler_captures_j_as_navigate_down() {
        let handler = TicketListHandler;
        match handler.handle_key(key(KeyCode::Char('j'))) {
            InputResult::Capture(Msg::Nav(NavMsg::TicketTableNavigate { delta: 1 })) => {}
            other => panic!("expected navigate down, got {other:?}"),
        }
    }

    #[test]
    fn handler_captures_k_as_navigate_up() {
        let handler = TicketListHandler;
        match handler.handle_key(key(KeyCode::Char('k'))) {
            InputResult::Capture(Msg::Nav(NavMsg::TicketTableNavigate { delta: -1 })) => {}
            other => panic!("expected navigate up, got {other:?}"),
        }
    }

    #[test]
    fn handler_captures_space_as_select() {
        let handler = TicketListHandler;
        match handler.handle_key(key(KeyCode::Char(' '))) {
            InputResult::Capture(Msg::Nav(NavMsg::TicketTableSelect)) => {}
            other => panic!("expected select, got {other:?}"),
        }
    }

    #[test]
    fn handler_captures_enter_as_select() {
        let handler = TicketListHandler;
        match handler.handle_key(key(KeyCode::Enter)) {
            InputResult::Capture(Msg::Nav(NavMsg::TicketTableSelect)) => {}
            other => panic!("expected select, got {other:?}"),
        }
    }

    #[test]
    fn handler_captures_h_as_page_left() {
        let handler = TicketListHandler;
        match handler.handle_key(key(KeyCode::Char('h'))) {
            InputResult::Capture(Msg::Nav(NavMsg::TicketTablePageLeft)) => {}
            other => panic!("expected page left, got {other:?}"),
        }
    }

    #[test]
    fn handler_captures_l_as_page_right() {
        let handler = TicketListHandler;
        match handler.handle_key(key(KeyCode::Char('l'))) {
            InputResult::Capture(Msg::Nav(NavMsg::TicketTablePageRight)) => {}
            other => panic!("expected page right, got {other:?}"),
        }
    }

    #[test]
    fn handler_bubbles_f_key() {
        let handler = TicketListHandler;
        assert!(matches!(
            handler.handle_key(key(KeyCode::Char('f'))),
            InputResult::Bubble
        ));
    }

    #[test]
    fn handler_bubbles_w_key() {
        let handler = TicketListHandler;
        assert!(matches!(
            handler.handle_key(key(KeyCode::Char('w'))),
            InputResult::Bubble
        ));
    }

    #[test]
    fn handler_captures_shift_c_as_create() {
        let handler = TicketListHandler;
        let key = KeyEvent::new(KeyCode::Char('C'), KeyModifiers::SHIFT);
        match handler.handle_key(key) {
            InputResult::Capture(Msg::Nav(NavMsg::TicketListCreate)) => {}
            other => panic!("expected ticket list create, got {other:?}"),
        }
    }

    #[test]
    fn handler_captures_shift_p_as_priority() {
        let handler = TicketListHandler;
        let key = KeyEvent::new(KeyCode::Char('P'), KeyModifiers::SHIFT);
        match handler.handle_key(key) {
            InputResult::Capture(Msg::Nav(NavMsg::TicketListPriority)) => {}
            other => panic!("expected ticket list priority, got {other:?}"),
        }
    }

    #[test]
    fn handler_bubbles_unrecognized() {
        let handler = TicketListHandler;
        assert!(matches!(
            handler.handle_key(key(KeyCode::Char('z'))),
            InputResult::Bubble
        ));
    }

    #[test]
    fn handler_has_footer_commands() {
        let handler = TicketListHandler;
        let cmds = handler.footer_commands();
        assert!(!cmds.is_empty());
        assert!(cmds.iter().any(|c| c.description == "Create"));
        assert!(cmds.iter().any(|c| c.description == "Close"));
        assert!(cmds.iter().any(|c| c.description == "Priority"));
        assert!(
            cmds.iter()
                .any(|c| c.description == "Details" && c.key_label == "Space")
        );
    }

    #[test]
    fn handler_name() {
        let handler = TicketListHandler;
        assert_eq!(handler.name(), "ticket_list");
    }

    // ── Navigation handler tests ─────────────────────────────────────

    #[test]
    fn navigate_down_increments_selection() {
        let mut model = Model::initial();
        model.ticket_list.table.tickets = vec![row("ur-001", "A"), row("ur-002", "B")];
        model.ticket_list.table.total_count = 2;
        let (new_model, cmds) =
            handle_ticket_table_nav(model, NavMsg::TicketTableNavigate { delta: 1 });
        assert_eq!(new_model.ticket_list.table.selected_row, 1);
        assert!(cmds.is_empty());
    }

    #[test]
    fn navigate_up_decrements_selection() {
        let mut model = Model::initial();
        model.ticket_list.table.tickets = vec![row("ur-001", "A"), row("ur-002", "B")];
        model.ticket_list.table.total_count = 2;
        model.ticket_list.table.selected_row = 1;
        let (new_model, cmds) =
            handle_ticket_table_nav(model, NavMsg::TicketTableNavigate { delta: -1 });
        assert_eq!(new_model.ticket_list.table.selected_row, 0);
        assert!(cmds.is_empty());
    }

    #[test]
    fn shift_v_marks_the_selected_ticket_to_verify() {
        let msg = handle_operation_key(key(KeyCode::Char('V')));
        assert!(matches!(msg, Some(Msg::Nav(NavMsg::TicketListToVerify))));
        let mut model = Model::initial();
        model.ticket_list.table.tickets = vec![row("ur-abc", "Test")];
        model.ticket_list.table.total_count = 1;
        let (model, cmds) = handle_ticket_table_nav(model, NavMsg::TicketListToVerify);
        assert!(cmds.iter().any(|c| matches!(
            c,
            crate::cmd::Cmd::TicketOp { op: TicketOpMsg::ToVerify { ticket_id }, .. }
                if ticket_id == "ur-abc"
        )));
        let status = model.ticket_list.table.tickets[0].ticket.status;
        assert_eq!(status, urukui::api::TicketStatus::ToVerify);
    }

    #[test]
    fn select_pushes_ticket_detail() {
        let mut model = Model::initial();
        model.ticket_list.table.tickets = vec![row("ur-abc", "Test")];
        model.ticket_list.table.total_count = 1;
        let (new_model, cmds) = handle_ticket_table_nav(model, NavMsg::TicketTableSelect);
        assert_eq!(
            new_model.navigation_model.current_page(),
            &PageId::TicketDetail {
                ticket_id: "ur-abc".to_string()
            }
        );
        assert!(!cmds.is_empty());
    }

    #[test]
    fn select_on_empty_is_noop() {
        let model = Model::initial();
        let (_, cmds) = handle_ticket_table_nav(model, NavMsg::TicketTableSelect);
        assert!(cmds.is_empty());
    }

    // ── Views, query and paging ──────────────────────────────────────

    fn query_of(cmd: &Cmd) -> Option<(&str, u32)> {
        match cmd {
            Cmd::Fetch(FetchCmd::QueryTickets {
                target: QueryTarget::List,
                q,
                offset,
                ..
            }) => Some((q.as_str(), *offset)),
            _ => None,
        }
    }

    fn loaded_model(n: usize, total: u32) -> Model {
        let mut model = Model::initial();
        let views = vec![view("v1", "Mine", "owner:me", "a")];
        model.ticket_list.active_view = Some(views[0].clone());
        model.ticket_list.query = "owner:me".into();
        model.ticket_list.views = LoadState::Loaded(views);
        model.ticket_list.data = LoadState::Loaded(());
        model
            .ticket_list
            .table
            .apply_page(0, crate::test_support::rows(n), total);
        model
    }

    /// Views fetched again after an edit elsewhere.
    fn views_changed(model: Model, views: Vec<View>) -> (Model, Vec<Cmd>) {
        apply_views(model, Ok(views))
    }

    fn list_queries(cmds: &[Cmd]) -> Vec<&str> {
        cmds.iter().filter_map(query_of).map(|(q, _)| q).collect()
    }

    #[test]
    fn active_view_edited_elsewhere_reruns_an_unmodified_list() {
        let model = loaded_model(3, 3);
        let edited = view("v1", "Mine", "owner:me status:all", "a");
        let (model, cmds) = views_changed(model, vec![edited.clone()]);
        assert_eq!(list_queries(&cmds), vec!["owner:me status:all"]);
        let page = DataMsg::TicketsQueried {
            target: QueryTarget::List,
            q: "owner:me status:all".into(),
            offset: 0,
            result: Ok((crate::test_support::rows(5), 5)),
        };
        let (model, _) = crate::update::update(model, Msg::Data(Box::new(page)));
        assert_eq!(model.ticket_list.query, "owner:me status:all");
        assert_eq!(model.ticket_list.active_view, Some(edited));
        assert!(!model.ticket_list.is_modified());
    }

    #[test]
    fn active_view_edited_elsewhere_leaves_a_modified_query_alone() {
        let mut model = loaded_model(3, 3);
        model.ticket_list.query = "owner:me type:design".into();
        let edited = view("v1", "Mine", "owner:me status:all", "a");
        let (model, cmds) = views_changed(model, vec![edited.clone()]);
        assert!(list_queries(&cmds).is_empty());
        assert_eq!(model.ticket_list.query, "owner:me type:design");
        assert_eq!(model.ticket_list.active_view, Some(edited));
        assert!(model.ticket_list.is_modified());
        assert_eq!(model.ticket_list.table.tickets.len(), 3);
    }

    #[test]
    fn active_view_deleted_elsewhere_switches_to_the_first_view() {
        let model = loaded_model(3, 3);
        let views = vec![
            view("v3", "Later", "p:3", "c"),
            view("v2", "First", "p:2", "b"),
        ];
        let (model, cmds) = views_changed(model, views);
        assert_eq!(list_queries(&cmds), vec!["p:2"]);
        let page = DataMsg::TicketsQueried {
            target: QueryTarget::List,
            q: "p:2".into(),
            offset: 0,
            result: Ok((crate::test_support::rows(1), 1)),
        };
        let (model, _) = crate::update::update(model, Msg::Data(Box::new(page)));
        assert_eq!(model.ticket_list.active_view.unwrap().id, "v2");
        assert_eq!(model.ticket_list.query, "p:2");
    }

    #[test]
    fn init_fetches_views_first() {
        let mut model = Model::initial();
        let cmd = start_ticket_list_fetch(&mut model);
        assert!(matches!(cmd, Cmd::Fetch(FetchCmd::Views)));
        assert!(model.ticket_list.views.is_loading());
    }

    #[test]
    fn first_views_load_starts_on_first_view_by_rank() {
        let model = Model::initial();
        let views = vec![
            view("v2", "Later", "type:design", "b"),
            view("v1", "First", "p:0", "a"),
        ];
        let (model, cmds) = apply_views(model, Ok(views));
        assert_eq!(query_of(&cmds[0]), Some(("p:0", 0)));
        let (model, _) = apply_query_page(model, "p:0".into(), 0, Ok((vec![], 0)));
        assert_eq!(model.ticket_list.active_view.as_ref().unwrap().id, "v1");
        assert_eq!(model.ticket_list.query, "p:0");
        assert!(!model.ticket_list.is_modified());
    }

    #[test]
    fn views_error_shows_in_banner() {
        let (model, _) = apply_views(Model::initial(), Err("internal: boom".into()));
        assert!(matches!(model.ticket_list.views, LoadState::Error(_)));
        assert_eq!(model.banner.unwrap().message, "internal: boom");
    }

    #[test]
    fn query_page_loads_rows_and_total() {
        let mut model = Model::initial();
        model.ticket_list.query = "q".into();
        let (model, _) =
            apply_query_page(model, "q".into(), 0, Ok((crate::test_support::rows(3), 3)));
        assert!(model.ticket_list.data.is_loaded());
        assert_eq!(model.ticket_list.table.tickets.len(), 3);
        assert_eq!(model.ticket_list.table.total_count, 3);
    }

    #[test]
    fn stale_query_answers_are_ignored() {
        let model = loaded_model(2, 2);
        let (model, _) = apply_query_page(model, "old".into(), 0, Ok((vec![], 0)));
        assert_eq!(model.ticket_list.table.tickets.len(), 2);
    }

    #[test]
    fn bad_query_keeps_rows_and_shows_server_error() {
        let mut model = loaded_model(2, 2);
        let _ = run_query(&mut model, "bogus:".into());
        let err = "invalid_argument: unknown term bogus".to_string();
        let (model, _) = apply_query_page(model, "bogus:".into(), 0, Err(err.clone()));
        assert_eq!(model.ticket_list.table.tickets.len(), 2);
        assert!(model.ticket_list.data.is_loaded());
        assert_eq!(model.banner.unwrap().message, err);
        assert_eq!(model.ticket_list.query, "owner:me");
    }

    #[test]
    fn after_a_rejected_query_paging_uses_the_previous_query() {
        let mut model = loaded_model(100, 250);
        model.ticket_list.table.page_size = 50;
        model.ticket_list.table.selected_row = 3;
        let _ = run_query(&mut model, "bogus:".into());
        let err = "invalid_argument: unknown term bogus".to_string();
        let (model, _) = apply_query_page(model, "bogus:".into(), 0, Err(err));
        assert_eq!(model.ticket_list.table.selected_row, 3, "selection kept");
        let (model, _) = handle_ticket_table_nav(model, NavMsg::TicketTablePageRight);
        let (_, cmds) = handle_ticket_table_nav(model, NavMsg::TicketTablePageRight);
        assert_eq!(query_of(&cmds[0]), Some(("owner:me", 100)));
    }

    #[test]
    fn paging_past_loaded_rows_fetches_next_server_page() {
        let mut model = loaded_model(100, 250);
        model.ticket_list.table.page_size = 50;
        let (model, cmds) = handle_ticket_table_nav(model, NavMsg::TicketTablePageRight);
        assert!(cmds.is_empty(), "page 2 is already loaded");
        let (model, cmds) = handle_ticket_table_nav(model, NavMsg::TicketTablePageRight);
        assert_eq!(query_of(&cmds[0]), Some(("owner:me", 100)));
        let (model, _) = apply_query_page(
            model,
            "owner:me".into(),
            100,
            Ok((crate::test_support::rows(100), 250)),
        );
        assert_eq!(model.ticket_list.table.tickets.len(), 200);
        let (model, _) = handle_ticket_table_nav(model, NavMsg::TicketTablePageRight);
        let (model, cmds) = handle_ticket_table_nav(model, NavMsg::TicketTablePageRight);
        assert_eq!(query_of(&cmds[0]), Some(("owner:me", 200)));
        let (model, _) = apply_query_page(
            model,
            "owner:me".into(),
            200,
            Ok((crate::test_support::rows(50), 250)),
        );
        let (_, cmds) = handle_ticket_table_nav(model, NavMsg::TicketTablePageRight);
        assert!(cmds.is_empty(), "no pages past total");
    }

    #[test]
    fn handler_v_and_slash_open_picker_and_query() {
        let handler = TicketListHandler;
        assert!(matches!(
            handler.handle_key(key(KeyCode::Char('v'))),
            InputResult::Capture(Msg::Nav(NavMsg::TicketListPickView))
        ));
        assert!(matches!(
            handler.handle_key(key(KeyCode::Char('/'))),
            InputResult::Capture(Msg::Nav(NavMsg::TicketListEditQuery))
        ));
    }

    #[test]
    fn handler_captures_shift_t_as_type() {
        let handler = TicketListHandler;
        let key = KeyEvent::new(KeyCode::Char('T'), KeyModifiers::SHIFT);
        match handler.handle_key(key) {
            InputResult::Capture(Msg::Nav(NavMsg::TicketListType)) => {}
            other => panic!("expected ticket list type, got {other:?}"),
        }
    }

    #[test]
    fn footer_commands_include_type() {
        let handler = TicketListHandler;
        let cmds = handler.footer_commands();
        assert!(
            cmds.iter()
                .any(|c| c.description == "Type" && c.key_label == "T")
        );
    }

    // ── Project scope ────────────────────────────────────────────────

    /// A loaded list inside project `uruk`, scoped to it.
    fn scoped_model(n: usize, total: u32) -> Model {
        let mut model = loaded_model(n, total);
        model.default_project = Some("uruk".into());
        model.ticket_list.scope = Some("uruk".into());
        model
    }

    fn page(model: Model, q: &str, offset: u32, n: usize, total: u32) -> Model {
        let rows = crate::test_support::rows(n);
        apply_query_page(model, q.into(), offset, Ok((rows, total))).0
    }

    #[test]
    fn first_query_in_a_project_is_scoped_and_unmodified() {
        let mut model = Model::initial();
        model.default_project = Some("uruk".into());
        model.ticket_list.scope = Some("uruk".into());
        let views = vec![view("v1", "Open", "is:open", "a")];
        let (model, cmds) = apply_views(model, Ok(views));
        assert_eq!(query_of(&cmds[0]), Some(("is:open project:uruk", 0)));
        let model = page(model, "is:open project:uruk", 0, 2, 2);
        assert_eq!(model.ticket_list.query, "is:open", "the term is not shown");
        assert!(!model.ticket_list.is_modified());
        assert_eq!(model.ticket_list.table.tickets.len(), 2);
    }

    #[test]
    fn a_query_naming_a_project_is_sent_unchanged() {
        for q in ["project:web status:all", "type:task -project:web", ""] {
            let mut model = scoped_model(1, 1);
            let cmd = run_query(&mut model, q.into());
            let want = if q.is_empty() { "project:uruk" } else { q };
            assert_eq!(query_of(&cmd), Some((want, 0)), "{q}");
        }
    }

    #[test]
    fn paging_resizing_and_refetch_keep_the_scope() {
        let mut model = scoped_model(100, 250);
        model.ticket_list.table.page_size = 50;
        assert_eq!(
            query_of(&refetch_first_page(&model)),
            Some(("owner:me project:uruk", 0))
        );
        let (model, _) = handle_ticket_table_nav(model, NavMsg::TicketTablePageRight);
        let (model, cmds) = handle_ticket_table_nav(model, NavMsg::TicketTablePageRight);
        assert_eq!(query_of(&cmds[0]), Some(("owner:me project:uruk", 100)));
        let model = page(model, "owner:me project:uruk", 100, 100, 250);
        assert_eq!(model.ticket_list.table.tickets.len(), 200);
        let mut model = scoped_model(10, 250);
        model.ticket_list.table.page_size = 10;
        let (_, cmds) = crate::components::ticket_table::set_rows(model, QueryTarget::List, 50);
        assert_eq!(query_of(&cmds[0]), Some(("owner:me project:uruk", 10)));
    }

    fn pick(model: Model, scope: Option<&str>) -> (Model, Vec<Cmd>) {
        pick_scope(model, scope.map(str::to_string))
    }

    #[test]
    fn picking_a_scope_reruns_from_the_first_page() {
        let mut model = scoped_model(5, 5);
        model.ticket_list.table.selected_row = 3;
        let (model, cmds) = pick(model, None);
        assert_eq!(query_of(&cmds[0]), Some(("owner:me", 0)));
        let model = page(model, "owner:me", 0, 9, 9);
        assert_eq!(model.ticket_list.scope, None);
        assert_eq!(model.ticket_list.table.selected_row, 0, "selection reset");
        assert_eq!(model.ticket_list.table.tickets.len(), 9);
        assert!(!model.ticket_list.is_modified());
        let (_, cmds) = pick(model, Some("web"));
        assert_eq!(query_of(&cmds[0]), Some(("owner:me project:web", 0)));
    }

    #[test]
    fn p_opens_the_scope_picker() {
        let (model, cmds) =
            handle_ticket_table_nav(loaded_model(2, 2), NavMsg::TicketListPickProject);
        assert!(list_queries(&cmds).is_empty());
        assert!(matches!(
            model.active_overlay,
            Some(crate::model::ActiveOverlay::ProjectPicker {
                purpose: crate::model::PickerPurpose::Scope,
                ..
            })
        ));
    }

    #[test]
    fn answers_from_before_a_scope_change_are_stale() {
        let model = scoped_model(2, 2);
        let (model, _) = pick(model, None);
        let model = page(model, "owner:me", 0, 7, 7);
        // A refetch sent while still scoped answers late.
        let model = page(model, "owner:me project:uruk", 0, 1, 1);
        assert_eq!(model.ticket_list.table.tickets.len(), 7);
        assert_eq!(model.ticket_list.scope, None);
        // And back: a late unscoped answer has the same user query.
        let (model, _) = pick(model, Some("uruk"));
        let model = page(model, "owner:me project:uruk", 0, 3, 3);
        let model = page(model, "owner:me", 0, 7, 7);
        assert_eq!(model.ticket_list.table.tickets.len(), 3);
    }

    #[test]
    fn a_second_pick_in_flight_wins() {
        let model = scoped_model(2, 2);
        let (model, _) = pick(model, None);
        let (model, cmds) = pick(model, Some("web"));
        assert_eq!(query_of(&cmds[0]), Some(("owner:me project:web", 0)));
        let model = page(model, "owner:me", 0, 7, 7);
        assert_eq!(model.ticket_list.table.tickets.len(), 2, "first pick stale");
        let model = page(model, "owner:me project:web", 0, 3, 3);
        assert_eq!(model.ticket_list.scope.as_deref(), Some("web"));
        assert_eq!(model.ticket_list.table.tickets.len(), 3);
    }

    #[test]
    fn a_pick_while_a_query_is_pending_reruns_that_query() {
        let mut model = scoped_model(2, 2);
        let _ = run_query(&mut model, "is:ready".into());
        let (model, cmds) = pick(model, Some("web"));
        assert_eq!(query_of(&cmds[0]), Some(("is:ready project:web", 0)));
        let model = page(model, "is:ready project:web", 0, 1, 1);
        assert_eq!(model.ticket_list.query, "is:ready");
        assert_eq!(model.ticket_list.scope.as_deref(), Some("web"));
    }

    #[test]
    fn a_pick_while_a_view_switch_is_pending_keeps_the_view() {
        let mut model = scoped_model(2, 2);
        let _ = select_view(&mut model, view("v2", "Ready", "is:ready", "b"));
        let (model, cmds) = pick(model, None);
        assert_eq!(query_of(&cmds[0]), Some(("is:ready", 0)));
        let model = page(model, "is:ready", 0, 1, 1);
        assert_eq!(model.ticket_list.active_view.as_ref().unwrap().id, "v2");
        assert!(!model.ticket_list.is_modified());
    }

    #[test]
    fn a_query_run_after_a_pending_pick_uses_its_scope() {
        let model = scoped_model(2, 2);
        let (mut model, _) = pick(model, None);
        let cmd = run_query(&mut model, "is:ready".into());
        assert_eq!(query_of(&cmd), Some(("is:ready", 0)));
    }

    fn header(model: &Model) -> String {
        let ctx = TuiContext::default();
        let area = Rect::new(0, 0, 60, 1);
        let mut buf = Buffer::empty(area);
        render_query_header(area, &mut buf, &ctx, model);
        (0..area.width)
            .map(|x| buf.cell((x, 0)).unwrap().symbol().to_string())
            .collect()
    }

    #[test]
    fn header_shows_the_scope_next_to_the_view() {
        let mut model = scoped_model(1, 1);
        assert!(header(&model).starts_with("uruk ▸ Mine  owner:me"));
        model.ticket_list.scope = None;
        assert!(header(&model).starts_with("all ▸ Mine"));
        model.ticket_list.query = "project:web".into();
        assert!(header(&model).starts_with("Mine*  project:web"));
        model.default_project = None;
        model.ticket_list.query = "owner:me".into();
        assert!(header(&model).starts_with("Mine  owner:me"));
    }

    #[test]
    fn handler_p_picks_a_project() {
        assert!(matches!(
            TicketListHandler.handle_key(key(KeyCode::Char('p'))),
            InputResult::Capture(Msg::Nav(NavMsg::TicketListPickProject))
        ));
    }

    // ── Goto targets tests ───────────────────────────────────────────

    #[test]
    fn goto_targets_include_standard_options() {
        let mut ticket = crate::test_support::ticket("ur-abc", "T");
        assert_eq!(build_ticket_goto_targets(&ticket).len(), 1);
        ticket.parent = Some("ur-p".into());
        ticket.feature = Some("F-1".into());
        let labels: Vec<_> = build_ticket_goto_targets(&ticket)
            .into_iter()
            .map(|t| t.label)
            .collect();
        assert_eq!(labels, ["Ticket Detail", "Parent ur-p", "Feature F-1"]);
    }
}
