use std::time::Instant;

use super::cmd::{Cmd, FetchCmd};
use super::components::banner::dispatch_banner_key;
use super::model::ActiveOverlay;
use super::model::{
    BannerModel, LoadState, Model, StatusModel, TicketActivitiesData, TicketDetailData,
    TicketDetailModel, TicketTableModel,
};
use super::msg::{
    DataMsg, Msg, NavMsg, OverlayMsg, QueryTarget, TicketOpMsg, TicketOpResultMsg, UiEventItem,
};
use super::navigation::TabId;

/// Pure update function: given the current model and a message, produces a new
/// model and a list of commands to execute.
///
/// This function must remain pure — no I/O, no async, no side effects. All
/// effects are expressed as `Cmd` values.
pub fn update(model: Model, msg: Msg) -> (Model, Vec<Cmd>) {
    match msg {
        Msg::Quit => {
            let mut model = model;
            model.should_quit = true;
            (model, vec![Cmd::Quit])
        }
        Msg::KeyPressed(key) => handle_key(model, key),
        Msg::Tick => handle_tick(model),
        Msg::Data(data_msg) => handle_data(model, *data_msg),
        Msg::Nav(nav_msg) => handle_nav(model, nav_msg),
        Msg::UiEvent(items) => handle_ui_event(model, items),
        Msg::BannerShow { message, variant } => handle_banner_show(model, message, variant),
        Msg::BannerDismiss => handle_banner_dismiss(model),
        Msg::StatusShow(text) => handle_status_show(model, text),
        Msg::StatusClear => handle_status_clear(model),
        Msg::Overlay(overlay_msg) => super::overlay_update::handle_overlay(model, overlay_msg),
        Msg::TicketOp(op_msg) => handle_ticket_op(model, op_msg),
        Msg::TicketOpResult(result_msg) => handle_ticket_op_result(model, result_msg),
    }
}

/// Handle a key press event through the priority dispatch chain:
///
/// 1. **Overlay** — if an overlay is active, its component `handle_key` captures
///    the key unconditionally (modal).
/// 2. **Banner** — if a banner is visible, `dispatch_banner_key` gets a chance.
///    If it returns `Some(msg)`, the key is captured; otherwise fall through.
/// 3. **Input stack** — `GlobalHandler`, `MarkdownScrollHandler`, etc.
/// 4. **Root page** — tab-specific key handling as a final fallback.
fn handle_key(model: Model, key: crossterm::event::KeyEvent) -> (Model, Vec<Cmd>) {
    // 1. Overlay gets unconditional capture (modal).
    if let Some(overlay) = model.active_overlay.as_ref() {
        let msg = dispatch_overlay_key(overlay, key);
        return update(model, msg);
    }

    // 2. Banner gets next crack at keys.
    if model.banner.is_some()
        && let Some(msg) = dispatch_banner_key(key)
    {
        return update(model, msg);
    }

    // 3. Input stack (GlobalHandler, MarkdownScrollHandler, etc.).
    match model.input_stack.dispatch(key) {
        Some(msg) => update(model, msg),
        // 4. Root page fallback.
        None => dispatch_root_page_key(model, key),
    }
}

/// Dispatch a key event to the active overlay's component `handle_key`.
/// Each overlay variant maps to a specific component module whose free function
/// handles all key events for that overlay (modal capture — always returns a `Msg`).
fn dispatch_overlay_key(overlay: &ActiveOverlay, key: crossterm::event::KeyEvent) -> Msg {
    use super::components::{
        create_action_menu, force_close_confirm, goto_menu, help_overlay, priority_picker,
        settings_overlay, text_input, title_input, type_menu,
    };

    match overlay {
        ActiveOverlay::PriorityPicker { .. } => priority_picker::handle_key(key),
        ActiveOverlay::TypeMenu { .. } => type_menu::handle_key(key),
        ActiveOverlay::GotoMenu { .. } => goto_menu::handle_key(key),
        ActiveOverlay::ViewPicker { .. } => super::components::view_picker::handle_key(key),
        ActiveOverlay::QueryInput { .. } => text_input::handle_query_key(key),
        ActiveOverlay::ForceCloseConfirm { .. } => force_close_confirm::handle_key(key),
        ActiveOverlay::CreateActionMenu { .. } => create_action_menu::handle_key(key),
        ActiveOverlay::ProjectInput { .. } => text_input::handle_key(key),
        ActiveOverlay::BranchInput { .. } => {
            use crossterm::event::KeyCode;
            match key.code {
                KeyCode::Esc => Msg::Overlay(OverlayMsg::BranchInputCancelled),
                KeyCode::Enter => Msg::Overlay(OverlayMsg::BranchInputSubmitRequest),
                KeyCode::Backspace => Msg::Overlay(OverlayMsg::BranchInputBackspace),
                KeyCode::Char(c) => Msg::Overlay(OverlayMsg::BranchInputChar(c)),
                _ => Msg::Overlay(OverlayMsg::Consumed),
            }
        }
        ActiveOverlay::TitleInput { .. } => title_input::handle_key(key),
        ActiveOverlay::Settings { .. } => settings_overlay::handle_key(key),
        ActiveOverlay::Help => help_overlay::handle_key(key),
    }
}

/// Dispatch a key event to the current root page's handler when the input
/// stack doesn't capture it. Root pages (e.g. TicketList)
/// don't push handlers onto the stack because they're always present and
/// never torn down during tab switches.
fn dispatch_root_page_key(model: Model, key: crossterm::event::KeyEvent) -> (Model, Vec<Cmd>) {
    use super::input::InputResult;
    use super::pages::ticket_detail::TicketDetailHandler;
    use super::pages::tickets_list::TicketListHandler;

    let handler: Option<&dyn super::input::InputHandler> =
        match model.navigation_model.current_page() {
            super::navigation::PageId::TicketList => Some(&TicketListHandler),
            super::navigation::PageId::TicketDetail { .. } => Some(&TicketDetailHandler),
            _ => None,
        };

    match handler {
        Some(h) => match h.handle_key(key) {
            InputResult::Capture(msg) => update(model, msg),
            InputResult::Bubble => (model, vec![]),
        },
        None => (model, vec![]),
    }
}

/// Handle a navigation message by delegating to the NavigationModel.
///
/// Takes ownership of the NavigationModel to avoid double-borrow of `model`,
/// since navigation methods need `&mut Model` for input stack manipulation.
fn handle_nav(model: Model, nav_msg: NavMsg) -> (Model, Vec<Cmd>) {
    // dispatch_page_nav routes to the appropriate page handler or falls through
    // to global navigation. It always returns Some.
    dispatch_page_nav(model, nav_msg).expect("dispatch_page_nav always returns Some")
}

/// Dispatch a NavMsg to the appropriate page-specific handler, or handle
/// it as a global navigation action (tab switch, push, pop, goto).
///
/// Always returns `Some` — the outer `handle_nav` simply unwraps the result.
fn dispatch_page_nav(model: Model, nav_msg: NavMsg) -> Option<(Model, Vec<Cmd>)> {
    if matches!(
        nav_msg,
        NavMsg::ActivitiesNavigate { .. }
            | NavMsg::ActivitiesPageRight
            | NavMsg::ActivitiesPageLeft
            | NavMsg::ActivitiesCycleFilter
            | NavMsg::ActivitiesRefresh
    ) {
        return Some(handle_activities_nav(model, nav_msg));
    }

    if matches!(
        nav_msg,
        NavMsg::BodyScrollDown | NavMsg::BodyScrollUp | NavMsg::BodyPageDown | NavMsg::BodyPageUp
    ) {
        return Some(handle_body_nav(model, nav_msg));
    }

    if matches!(
        nav_msg,
        NavMsg::TicketTableNavigate { .. }
            | NavMsg::TicketTablePageRight
            | NavMsg::TicketTablePageLeft
            | NavMsg::TicketTableSelect
            | NavMsg::TicketListRefresh
            | NavMsg::TicketListPriority
            | NavMsg::TicketListClose
            | NavMsg::TicketListOpen
            | NavMsg::TicketListGoto
            | NavMsg::TicketListCreate
            | NavMsg::TicketListEdit
            | NavMsg::TicketListType
            | NavMsg::TicketListPickView
            | NavMsg::TicketListEditQuery
    ) {
        return Some(super::pages::tickets_list::handle_ticket_table_nav(
            model, nav_msg,
        ));
    }

    if matches!(
        nav_msg,
        NavMsg::TicketDetailNavigate { .. }
            | NavMsg::TicketDetailPageRight
            | NavMsg::TicketDetailPageLeft
            | NavMsg::TicketDetailSelect
            | NavMsg::TicketDetailRefresh
            | NavMsg::TicketDetailPriority
            | NavMsg::TicketDetailClose
            | NavMsg::TicketDetailOpen
            | NavMsg::TicketDetailGoto
            | NavMsg::TicketDetailToggleClosed
            | NavMsg::TicketDetailOpenDescription
            | NavMsg::TicketDetailOpenActivities
            | NavMsg::TicketDetailCreateChild
            | NavMsg::TicketDetailEdit
            | NavMsg::TicketDetailType
    ) {
        return Some(super::pages::ticket_detail::handle_ticket_detail_nav(
            model, nav_msg,
        ));
    }

    Some(handle_global_nav(model, nav_msg))
}

/// Handle global navigation actions: tab switching, pushing, popping, and goto.
fn handle_global_nav(mut model: Model, nav_msg: NavMsg) -> (Model, Vec<Cmd>) {
    let mut nav = std::mem::replace(
        &mut model.navigation_model,
        super::navigation::NavigationModel::initial(),
    );
    let cmds = match nav_msg {
        NavMsg::TabSwitch(tab) => nav.switch_tab(tab, &mut model),
        NavMsg::TabNext => {
            let next = nav.active_tab.next();
            nav.switch_tab(next, &mut model)
        }
        NavMsg::Push(page) => nav.push(page, &mut model),
        NavMsg::Pop => nav.pop(&mut model),
        NavMsg::Goto(page) => nav.goto(page, &mut model),
        // Already handled by page-specific handlers above
        _ => vec![],
    };
    model.navigation_model = nav;
    (model, cmds)
}

/// Handle navigation messages specific to the activities page.
fn handle_activities_nav(mut model: Model, nav_msg: NavMsg) -> (Model, Vec<Cmd>) {
    let Some(ref mut am) = model.ticket_activities else {
        return (model, vec![]);
    };

    match nav_msg {
        NavMsg::ActivitiesNavigate { delta } => {
            activities_navigate(am, delta);
        }
        NavMsg::ActivitiesPageRight => {
            activities_page_right(am);
        }
        NavMsg::ActivitiesPageLeft => {
            activities_page_left(am);
        }
        NavMsg::ActivitiesCycleFilter => {
            if let Some(cmd) = activities_cycle_filter(am) {
                return (model, vec![cmd]);
            }
        }
        NavMsg::ActivitiesRefresh => {
            let cmd = activities_refresh(am);
            return (model, vec![cmd]);
        }
        _ => {}
    }
    (model, vec![])
}

/// Navigate up/down within the current activities page.
fn activities_navigate(am: &mut super::model::TicketActivitiesModel, delta: i32) {
    if delta > 0 {
        let page_count = page_activity_count(am);
        if page_count > 0 && am.selected_row < page_count - 1 {
            am.selected_row += 1;
        }
    } else if am.selected_row > 0 {
        am.selected_row -= 1;
    }
}

/// Navigate to the next page in the activities table.
fn activities_page_right(am: &mut super::model::TicketActivitiesModel) {
    let total_pages = activities_total_pages(am);
    if am.current_page + 1 < total_pages {
        am.current_page += 1;
        am.selected_row = 0;
    }
}

/// Navigate to the previous page in the activities table.
fn activities_page_left(am: &mut super::model::TicketActivitiesModel) {
    if am.current_page > 0 {
        am.current_page -= 1;
        am.selected_row = 0;
    }
}

/// Cycle the author filter and return a fetch command if the filter changed.
fn activities_cycle_filter(am: &mut super::model::TicketActivitiesModel) -> Option<Cmd> {
    if am.authors.len() <= 1 {
        return None;
    }
    am.author_index = (am.author_index + 1) % am.authors.len();
    am.current_page = 0;
    am.selected_row = 0;
    am.data = LoadState::Loading;
    Some(activities_fetch_cmd(am))
}

/// Mark activities stale and return the fetch command to refresh.
fn activities_refresh(am: &mut super::model::TicketActivitiesModel) -> Cmd {
    am.data = LoadState::Loading;
    activities_fetch_cmd(am)
}

/// Build the fetch command for the current activities model state.
fn activities_fetch_cmd(am: &super::model::TicketActivitiesModel) -> Cmd {
    let author_filter = if am.author_index == 0 {
        None
    } else {
        am.authors.get(am.author_index).cloned()
    };
    Cmd::Fetch(FetchCmd::Activities {
        ticket_id: am.ticket_id.clone(),
        author_filter,
    })
}

/// Count activities on the current page for navigation clamping.
fn page_activity_count(am: &super::model::TicketActivitiesModel) -> usize {
    let total = am.data.data().map(|d| d.activities.len()).unwrap_or(0);
    let start = am.current_page * am.page_size;
    if start >= total {
        return 0;
    }
    (start + am.page_size).min(total) - start
}

/// Calculate total pages for the activities model.
fn activities_total_pages(am: &super::model::TicketActivitiesModel) -> usize {
    let total = am.data.data().map(|d| d.activities.len()).unwrap_or(0);
    if total == 0 || am.page_size == 0 {
        1
    } else {
        total.div_ceil(am.page_size)
    }
}

/// Handle navigation messages specific to the body/help pages.
fn handle_body_nav(mut model: Model, nav_msg: NavMsg) -> (Model, Vec<Cmd>) {
    let scroll = if matches!(
        model.navigation_model.current_page(),
        super::navigation::PageId::HelpPage
    ) {
        Some(&mut model.help_page.scroll)
    } else {
        model.ticket_body.as_mut().map(|bm| &mut bm.scroll)
    };

    if let Some(scroll) = scroll {
        match nav_msg {
            NavMsg::BodyScrollDown => scroll.scroll_down(1),
            NavMsg::BodyScrollUp => scroll.scroll_up(1),
            NavMsg::BodyPageDown => scroll.page_down(),
            NavMsg::BodyPageUp => scroll.page_up(),
            _ => {}
        }
    }
    (model, vec![])
}

/// Handle a tick: auto-dismiss expired banners and flush dirty tabs.
fn handle_tick(mut model: Model) -> (Model, Vec<Cmd>) {
    let mut cmds = Vec::new();

    // Check for banner auto-dismiss (success banners expire after timeout).
    if model.banner.as_ref().is_some_and(|b| b.is_expired()) {
        model.banner = None;
    }

    if model.ui_event_throttle.should_flush() {
        cmds = flush_throttle(&mut model);
    }

    (model, cmds)
}

/// Handle a batch of UI events from the server's event stream.
///
/// Maps entity types to the tabs whose data needs refreshing and accumulates
/// them in the throttle. If no cooldown is active, flushes immediately.
fn handle_ui_event(mut model: Model, items: Vec<UiEventItem>) -> (Model, Vec<Cmd>) {
    // Filter events by project when a project filter is active. Entity IDs
    // follow the `{project}-{hash}` convention, so we check the prefix.
    let items: Vec<UiEventItem> = if let Some(ref project) = model.project_filter {
        let prefix = format!("{project}-");
        items
            .into_iter()
            .filter(|item| item.entity_id.starts_with(&prefix))
            .collect()
    } else {
        items
    };

    let dirty_tabs = items
        .iter()
        .filter_map(|item| match item.entity_type.as_str() {
            "ticket" => Some(TabId::Tickets),
            _ => None,
        });
    model.ui_event_throttle.mark_dirty(dirty_tabs);

    let cmds = if model.ui_event_throttle.should_flush() {
        flush_throttle(&mut model)
    } else {
        vec![]
    };
    (model, cmds)
}

/// Flush the throttle: issue re-fetch commands for all dirty tabs.
///
/// For the active tab, issues a direct fetch command. For non-active tabs,
/// the data will be marked stale on the next tab switch (the LoadState is
/// set back to NotLoaded so it re-fetches when viewed).
fn flush_throttle(model: &mut Model) -> Vec<Cmd> {
    let result = model.ui_event_throttle.flush();
    if result.dirty_tabs.is_empty() {
        return vec![];
    }

    let active_tab = model.navigation_model.active_tab;
    let mut cmds = Vec::new();

    for tab in &result.dirty_tabs {
        if *tab == active_tab {
            cmds.push(fetch_cmd_for_tab(*tab, model));
        } else {
            invalidate_tab(*tab, model);
        }
    }
    cmds
}

/// Return the appropriate fetch `Cmd` for a given tab.
fn fetch_cmd_for_tab(tab: TabId, model: &Model) -> Cmd {
    match tab {
        TabId::Tickets => {
            let list = Cmd::Fetch(FetchCmd::QueryTickets {
                target: QueryTarget::List,
                q: model.ticket_list.query.clone(),
                offset: 0,
            });
            // If a ticket detail is open, also re-fetch it.
            let detail = super::pages::ticket_detail::build_detail_fetch_cmd(model);
            Cmd::batch(vec![list, detail])
        }
        TabId::Help => Cmd::None, // static content, no fetch needed
    }
}

/// Set a non-active tab's data back to `NotLoaded` so it re-fetches when viewed.
fn invalidate_tab(tab: TabId, model: &mut Model) {
    match tab {
        TabId::Tickets => model.ticket_list.data = LoadState::NotLoaded,
        TabId::Help => {} // static content, nothing to invalidate
    }
}

/// Show a banner: set the model's banner state.
fn handle_banner_show(
    mut model: Model,
    message: String,
    variant: super::components::banner::BannerVariant,
) -> (Model, Vec<Cmd>) {
    model.banner = Some(BannerModel {
        message,
        variant,
        created_at: Instant::now(),
    });
    (model, vec![])
}

/// Dismiss the active banner: clear the model state.
fn handle_banner_dismiss(mut model: Model) -> (Model, Vec<Cmd>) {
    model.banner = None;
    (model, vec![])
}

/// Show a status message in the header area.
fn handle_status_show(mut model: Model, text: String) -> (Model, Vec<Cmd>) {
    model.status = Some(StatusModel { text });
    (model, vec![])
}

/// Clear the current status message.
fn handle_status_clear(mut model: Model) -> (Model, Vec<Cmd>) {
    model.status = None;
    (model, vec![])
}

/// Handle a ticket operation request: return the Cmd to execute and set a
/// status message while the operation is in flight.
fn handle_ticket_op(model: Model, op: TicketOpMsg) -> (Model, Vec<Cmd>) {
    let status_text = match &op {
        TicketOpMsg::Close { ticket_id } => format!("Closing {ticket_id}..."),
        TicketOpMsg::ForceClose { ticket_id } => format!("Force-closing {ticket_id}..."),
        TicketOpMsg::SetPriority {
            ticket_id,
            priority,
        } => format!("Setting P{priority} on {ticket_id}..."),
        TicketOpMsg::SetType {
            ticket_id,
            ticket_type,
        } => format!("Setting type to {ticket_type} on {ticket_id}..."),
        TicketOpMsg::Create { pending } => format!("Creating ticket in {}...", pending.project),
        TicketOpMsg::Open { ticket_id } => format!("Reopening {ticket_id}..."),
        TicketOpMsg::SetBranch { ticket_id, branch } => {
            if branch.is_empty() {
                format!("Clearing branch on {ticket_id}...")
            } else {
                format!("Setting branch to {branch} on {ticket_id}...")
            }
        }
        TicketOpMsg::UpdateFields { ticket_id, .. } => {
            format!("Updating {ticket_id}...")
        }
    };

    // Feed through update to set the status and issue the command.
    let (model, mut cmds) = update(model, Msg::StatusShow(status_text));
    cmds.push(Cmd::TicketOp(op));
    (model, cmds)
}

/// Handle a ticket operation result: clear status, show banner.
///
/// Success results show an auto-dismissing success banner.
/// Error results show a sticky error banner.
/// Priority-set success is silent (no banner) since the UI updates via events.
fn handle_ticket_op_result(model: Model, result_msg: TicketOpResultMsg) -> (Model, Vec<Cmd>) {
    use super::components::banner::BannerVariant;

    let (model, _) = update(model, Msg::StatusClear);

    let (result, silent_on_success, pending) = match result_msg {
        TicketOpResultMsg::Closed { result } => (result, false, None),
        TicketOpResultMsg::ForceClosed { result } => (result, true, None),
        TicketOpResultMsg::PrioritySet { result } => (result, true, None),
        TicketOpResultMsg::TypeSet { result } => (result, true, None),
        TicketOpResultMsg::BranchSet { result } => (result, false, None),
        TicketOpResultMsg::Created { result, pending } => (result, false, pending),
        TicketOpResultMsg::Opened { result } => (result, false, None),
        TicketOpResultMsg::Updated { result } => (result, false, None),
    };

    match result {
        Ok(message) => {
            if silent_on_success {
                (model, vec![])
            } else {
                update(
                    model,
                    Msg::BannerShow {
                        message,
                        variant: BannerVariant::Success,
                    },
                )
            }
        }
        Err(message) => {
            let (model, mut cmds) = update(
                model,
                Msg::BannerShow {
                    message,
                    variant: BannerVariant::Error,
                },
            );
            if let Some(pending) = pending {
                let (model, overlay_cmds) = update(
                    model,
                    Msg::Overlay(OverlayMsg::OpenCreateActionMenu { pending }),
                );
                cmds.extend(overlay_cmds);
                (model, cmds)
            } else {
                (model, cmds)
            }
        }
    }
}

/// Handle a data message by updating the appropriate sub-model's `LoadState`.
fn handle_data(mut model: Model, data_msg: DataMsg) -> (Model, Vec<Cmd>) {
    match data_msg {
        DataMsg::ViewsLoaded(result) => {
            return super::pages::tickets_list::apply_views(model, result);
        }
        DataMsg::TicketsQueried {
            target: QueryTarget::List,
            q,
            offset,
            result,
        } => return super::pages::tickets_list::apply_query_page(model, q, offset, result),
        DataMsg::TicketsQueried {
            target: QueryTarget::Children { ticket_id },
            q,
            offset,
            result,
        } => {
            return super::pages::ticket_detail::apply_children_page(
                model, &ticket_id, &q, offset, result,
            );
        }
        DataMsg::DetailLoaded(result) => {
            if let Some(ref mut detail_model) = model.ticket_detail {
                detail_model.data = match *result {
                    Ok(detail) => LoadState::Loaded(TicketDetailData { detail }),
                    Err(e) => LoadState::Error(e),
                };
            }
        }
        DataMsg::ActivitiesLoaded { ticket_id, result } => {
            if let Some(ref mut detail_model) = model.ticket_detail
                && detail_model.ticket_id == ticket_id
            {
                detail_model.activities = match &result {
                    Ok(activities) => LoadState::Loaded(TicketActivitiesData {
                        activities: activities.clone(),
                    }),
                    Err(e) => LoadState::Error(e.clone()),
                };
            }
            // Also update the full-screen activities page model if active.
            super::pages::ticket_activities::handle_activities_data(&mut model, ticket_id, result);
        }
    }
    (model, vec![])
}

/// Set a sub-model to `Loading` and return the corresponding fetch command
/// for the ticket list page.
pub fn start_ticket_list_fetch(model: &mut Model) -> Cmd {
    super::pages::tickets_list::start_ticket_list_fetch(model)
}

/// Set a sub-model to `Loading` and return the corresponding fetch command
/// for the ticket detail page.
pub fn start_ticket_detail_fetch(model: &mut Model, ticket_id: String) -> Cmd {
    // Preserve show_closed from a previous detail model if re-fetching same ticket.
    let show_closed = model
        .ticket_detail
        .as_ref()
        .filter(|d| d.ticket_id == ticket_id)
        .is_none_or(|d| d.show_closed);
    model.ticket_detail = Some(TicketDetailModel {
        ticket_id,
        data: LoadState::Loading,
        activities: LoadState::Loading,
        children_table: TicketTableModel::empty(),
        show_closed,
    });
    super::pages::ticket_detail::build_detail_fetch_cmd(model)
}

#[cfg(test)]
mod tests {
    use crossterm::event::{KeyCode, KeyEvent, KeyEventKind, KeyEventState, KeyModifiers};
    use ur_rpc::proto::ticket::GetTicketResponse;

    use super::*;

    fn make_key(code: KeyCode, modifiers: KeyModifiers) -> KeyEvent {
        KeyEvent {
            code,
            modifiers,
            kind: KeyEventKind::Press,
            state: KeyEventState::NONE,
        }
    }

    #[test]
    fn quit_message_sets_should_quit() {
        let model = Model::initial();
        let (new_model, cmds) = update(model, Msg::Quit);
        assert!(new_model.should_quit);
        assert!(cmds.iter().any(|c| matches!(c, Cmd::Quit)));
    }

    #[test]
    fn ctrl_c_triggers_quit() {
        let model = Model::initial();
        let key = make_key(KeyCode::Char('c'), KeyModifiers::CONTROL);
        let (new_model, cmds) = update(model, Msg::KeyPressed(key));
        assert!(new_model.should_quit);
        assert!(cmds.iter().any(|c| matches!(c, Cmd::Quit)));
    }

    #[test]
    fn tick_is_noop_when_no_dirty_tabs() {
        let model = Model::initial();
        let (new_model, cmds) = update(model, Msg::Tick);
        assert!(!new_model.should_quit);
        assert!(cmds.is_empty());
    }

    #[test]
    fn regular_key_is_noop() {
        let model = Model::initial();
        let key = make_key(KeyCode::Char('a'), KeyModifiers::NONE);
        let (new_model, cmds) = update(model, Msg::KeyPressed(key));
        assert!(!new_model.should_quit);
        assert!(cmds.is_empty());
    }

    #[test]
    fn data_query_page_loads_list() {
        let model = Model::initial();
        let msg = Msg::Data(Box::new(DataMsg::TicketsQueried {
            target: QueryTarget::List,
            q: String::new(),
            offset: 0,
            result: Ok((crate::test_support::rows(2), 2)),
        }));
        let (new_model, cmds) = update(model, msg);
        assert!(new_model.ticket_list.data.is_loaded());
        assert!(cmds.is_empty());
        assert_eq!(new_model.ticket_list.table.tickets.len(), 2);
    }

    #[test]
    fn data_query_error_before_first_load_is_page_error_and_banner() {
        let model = Model::initial();
        let msg = Msg::Data(Box::new(DataMsg::TicketsQueried {
            target: QueryTarget::List,
            q: String::new(),
            offset: 0,
            result: Err("invalid_argument: bad".into()),
        }));
        let (new_model, _) = update(model, msg);
        assert!(matches!(
            new_model.ticket_list.data,
            LoadState::Error(ref e) if e == "invalid_argument: bad"
        ));
        assert!(new_model.banner.is_some());
    }

    #[test]
    fn data_detail_loaded_updates_existing_detail_model() {
        let mut model = Model::initial();
        model.ticket_detail = Some(TicketDetailModel {
            ticket_id: "ur-abc".to_string(),
            data: LoadState::Loading,
            activities: LoadState::Loading,
            children_table: TicketTableModel::empty(),
            show_closed: false,
        });
        let msg = Msg::Data(Box::new(DataMsg::DetailLoaded(Box::new(Ok(
            GetTicketResponse::default(),
        )))));
        let (new_model, _) = update(model, msg);
        let detail = new_model.ticket_detail.unwrap();
        assert!(detail.data.is_loaded());
    }

    #[test]
    fn data_detail_loaded_ignored_when_no_detail_model() {
        let model = Model::initial();
        assert!(model.ticket_detail.is_none());
        let msg = Msg::Data(Box::new(DataMsg::DetailLoaded(Box::new(Ok(
            GetTicketResponse::default(),
        )))));
        let (new_model, _) = update(model, msg);
        // No detail model to update, so it remains None
        assert!(new_model.ticket_detail.is_none());
    }

    #[test]
    fn data_activities_loaded_matches_ticket_id() {
        let mut model = Model::initial();
        model.ticket_detail = Some(TicketDetailModel {
            ticket_id: "ur-xyz".to_string(),
            data: LoadState::Loading,
            activities: LoadState::Loading,
            children_table: TicketTableModel::empty(),
            show_closed: false,
        });
        let msg = Msg::Data(Box::new(DataMsg::ActivitiesLoaded {
            ticket_id: "ur-xyz".to_string(),
            result: Ok(vec![]),
        }));
        let (new_model, _) = update(model, msg);
        let detail = new_model.ticket_detail.unwrap();
        assert!(detail.activities.is_loaded());
    }

    #[test]
    fn data_activities_loaded_ignores_mismatched_ticket_id() {
        let mut model = Model::initial();
        model.ticket_detail = Some(TicketDetailModel {
            ticket_id: "ur-xyz".to_string(),
            data: LoadState::Loading,
            activities: LoadState::Loading,
            children_table: TicketTableModel::empty(),
            show_closed: false,
        });
        let msg = Msg::Data(Box::new(DataMsg::ActivitiesLoaded {
            ticket_id: "ur-other".to_string(),
            result: Ok(vec![]),
        }));
        let (new_model, _) = update(model, msg);
        let detail = new_model.ticket_detail.unwrap();
        // Should still be Loading because ticket IDs don't match
        assert!(detail.activities.is_loading());
    }

    #[test]
    fn start_ticket_list_fetch_loads_views_first() {
        let mut model = Model::initial();
        let cmd = start_ticket_list_fetch(&mut model);
        assert!(model.ticket_list.views.is_loading());
        assert!(matches!(cmd, Cmd::Fetch(FetchCmd::Views)));
    }

    #[test]
    fn view_switch_runs_the_views_query() {
        use crate::test_support::view;
        let mut model = Model::initial();
        crate::pages::tickets_list::set_views(
            &mut model,
            vec![
                view("v1", "One", "p:0", "a"),
                view("v2", "Two", "type:design", "b"),
            ],
        );
        let cmd = start_ticket_list_fetch(&mut model);
        assert!(matches!(
            cmd,
            Cmd::Fetch(FetchCmd::QueryTickets { ref q, offset: 0, .. }) if q == "p:0"
        ));
        let (model, _) = update(model, Msg::Overlay(OverlayMsg::OpenViewPicker));
        let (model, _) = update(
            model,
            Msg::Overlay(OverlayMsg::ViewPickerNavigate { delta: 1 }),
        );
        let (model, cmds) = update(model, Msg::Overlay(OverlayMsg::ViewPickerConfirm));
        assert!(model.active_overlay.is_none());
        assert_eq!(model.ticket_list.active_view.as_ref().unwrap().id, "v2");
        assert_eq!(model.ticket_list.query, "type:design");
        assert!(matches!(
            cmds[0],
            Cmd::Fetch(FetchCmd::QueryTickets { ref q, offset: 0, .. }) if q == "type:design"
        ));
    }

    #[test]
    fn query_submit_runs_the_typed_query() {
        let model = Model::initial();
        let (model, _) = update(model, Msg::Overlay(OverlayMsg::OpenQueryInput));
        let mut model = model;
        for c in "is:ready".chars() {
            model = update(model, Msg::Overlay(OverlayMsg::QueryInputChar(c))).0;
        }
        let (model, cmds) = update(model, Msg::Overlay(OverlayMsg::QueryInputSubmit));
        assert!(model.active_overlay.is_none());
        assert_eq!(model.ticket_list.query, "is:ready");
        assert!(matches!(
            cmds[0],
            Cmd::Fetch(FetchCmd::QueryTickets { ref q, offset: 0, .. }) if q == "is:ready"
        ));
    }

    #[test]
    fn start_ticket_detail_fetch_creates_detail_model() {
        let mut model = Model::initial();
        let cmd = start_ticket_detail_fetch(&mut model, "ur-abc".to_string());
        let detail = model.ticket_detail.unwrap();
        assert_eq!(detail.ticket_id, "ur-abc");
        assert!(detail.data.is_loading());
        assert!(detail.activities.is_loading());
        assert!(matches!(cmd, Cmd::Batch(_)));
    }

    #[test]
    fn nav_tab_switch_changes_active_tab() {
        use crate::navigation::TabId;
        let model = Model::initial();
        let (new_model, _cmds) = update(model, Msg::Nav(NavMsg::TabSwitch(TabId::Help)));
        assert_eq!(new_model.navigation_model.active_tab, TabId::Help);
    }

    #[test]
    fn nav_tab_next_cycles_tab() {
        use crate::navigation::TabId;
        let model = Model::initial();
        assert_eq!(model.navigation_model.active_tab, TabId::Tickets);
        let (new_model, _cmds) = update(model, Msg::Nav(NavMsg::TabNext));
        assert_eq!(new_model.navigation_model.active_tab, TabId::Help);
    }

    #[test]
    fn nav_push_adds_page() {
        use crate::navigation::PageId;
        let model = Model::initial();
        let (new_model, cmds) = update(
            model,
            Msg::Nav(NavMsg::Push(PageId::TicketDetail {
                ticket_id: "ur-abc".into(),
            })),
        );
        assert_eq!(new_model.navigation_model.active_stack_depth(), 2);
        assert!(!cmds.is_empty());
    }

    #[test]
    fn nav_pop_removes_page() {
        use crate::navigation::PageId;
        let model = Model::initial();
        // First push a detail page
        let (model, _) = update(
            model,
            Msg::Nav(NavMsg::Push(PageId::TicketDetail {
                ticket_id: "ur-abc".into(),
            })),
        );
        assert_eq!(model.navigation_model.active_stack_depth(), 2);

        // Then pop it
        let (new_model, _cmds) = update(model, Msg::Nav(NavMsg::Pop));
        assert_eq!(new_model.navigation_model.active_stack_depth(), 1);
    }

    #[test]
    fn nav_goto_pushes_if_not_current() {
        use crate::navigation::PageId;
        let model = Model::initial();
        let (new_model, cmds) = update(
            model,
            Msg::Nav(NavMsg::Goto(PageId::TicketDetail {
                ticket_id: "ur-xyz".into(),
            })),
        );
        assert_eq!(new_model.navigation_model.active_stack_depth(), 2);
        assert!(!cmds.is_empty());
    }

    #[test]
    fn nav_goto_same_page_is_noop() {
        use crate::navigation::PageId;
        let model = Model::initial();
        let (new_model, cmds) = update(model, Msg::Nav(NavMsg::Goto(PageId::TicketList)));
        assert_eq!(new_model.navigation_model.active_stack_depth(), 1);
        assert!(cmds.is_empty());
    }

    #[test]
    fn ui_event_ticket_triggers_fetch_for_active_tab() {
        // Active tab is Tickets by default, so a ticket event should produce a fetch.
        let model = Model::initial();
        let msg = Msg::UiEvent(vec![UiEventItem {
            entity_type: "ticket".to_string(),
            entity_id: "ur-abc".to_string(),
        }]);
        let (new_model, cmds) = update(model, msg);
        // Throttle should have flushed (no prior cooldown).
        assert!(new_model.ui_event_throttle.dirty.is_empty());
        assert!(!cmds.is_empty());
    }

    #[test]
    fn ui_event_throttle_accumulates_during_cooldown() {
        let model = Model::initial();
        // First event: flushes immediately (no cooldown).
        let msg = Msg::UiEvent(vec![UiEventItem {
            entity_type: "ticket".to_string(),
            entity_id: "ur-1".to_string(),
        }]);
        let (model, _) = update(model, msg);

        // Cooldown is now active. Second event should accumulate.
        let msg2 = Msg::UiEvent(vec![UiEventItem {
            entity_type: "ticket".to_string(),
            entity_id: "ur-2".to_string(),
        }]);
        let (new_model, cmds) = update(model, msg2);
        // Tickets tab should be dirty but not flushed (in cooldown).
        assert!(new_model.ui_event_throttle.dirty.contains(&TabId::Tickets));
        assert!(cmds.is_empty());
    }

    #[test]
    fn tick_flushes_throttle_after_cooldown() {
        use std::time::{Duration, Instant};

        let mut model = Model::initial();
        // Simulate dirty tabs with an expired cooldown.
        model.ui_event_throttle.mark_dirty([TabId::Tickets]);
        model.ui_event_throttle.cooldown_start = Some(Instant::now() - Duration::from_millis(300));

        let (new_model, cmds) = update(model, Msg::Tick);
        assert!(new_model.ui_event_throttle.dirty.is_empty());
        assert!(!cmds.is_empty());
    }

    #[test]
    fn tick_does_not_flush_during_cooldown() {
        use std::time::Instant;

        let mut model = Model::initial();
        // Simulate dirty tabs with an active cooldown.
        model.ui_event_throttle.mark_dirty([TabId::Tickets]);
        model.ui_event_throttle.cooldown_start = Some(Instant::now());

        let (new_model, cmds) = update(model, Msg::Tick);
        assert!(!new_model.ui_event_throttle.dirty.is_empty());
        assert!(cmds.is_empty());
    }

    #[test]
    fn ui_event_unknown_type_is_noop() {
        let model = Model::initial();
        let msg = Msg::UiEvent(vec![UiEventItem {
            entity_type: "unknown".to_string(),
            entity_id: "x".to_string(),
        }]);
        let (new_model, cmds) = update(model, msg);
        assert!(new_model.ui_event_throttle.dirty.is_empty());
        assert!(cmds.is_empty());
    }

    #[test]
    fn ui_event_empty_batch_is_noop() {
        let model = Model::initial();
        let msg = Msg::UiEvent(vec![]);
        let (new_model, cmds) = update(model, msg);
        assert!(new_model.ui_event_throttle.dirty.is_empty());
        assert!(cmds.is_empty());
    }

    #[test]
    fn fetch_cmd_for_tab_includes_detail_refetch() {
        let mut model = Model::initial();
        model.ticket_detail = Some(TicketDetailModel {
            ticket_id: "ur-det".to_string(),
            data: LoadState::Loading,
            activities: LoadState::Loading,
            children_table: TicketTableModel::empty(),
            show_closed: false,
        });
        let cmd = fetch_cmd_for_tab(TabId::Tickets, &model);
        // Should be a Batch containing ticket list + detail + activities.
        assert!(matches!(cmd, Cmd::Batch(_)));
    }

    #[test]
    fn banner_show_sets_banner() {
        use super::super::components::banner::BannerVariant;
        let model = Model::initial();
        let initial_stack_len = model.input_stack.len();
        let (new_model, cmds) = update(
            model,
            Msg::BannerShow {
                message: "Success!".into(),
                variant: BannerVariant::Success,
            },
        );
        assert!(new_model.banner.is_some());
        let banner = new_model.banner.as_ref().unwrap();
        assert_eq!(banner.message, "Success!");
        assert_eq!(banner.variant, BannerVariant::Success);
        // Banner no longer touches the input stack.
        assert_eq!(new_model.input_stack.len(), initial_stack_len);
        assert!(cmds.is_empty());
    }

    #[test]
    fn banner_show_replaces_existing_banner() {
        use super::super::components::banner::BannerVariant;
        let model = Model::initial();
        let initial_stack_len = model.input_stack.len();

        // Show first banner
        let (model, _) = update(
            model,
            Msg::BannerShow {
                message: "First".into(),
                variant: BannerVariant::Success,
            },
        );
        assert_eq!(model.input_stack.len(), initial_stack_len);

        // Show second banner (should replace)
        let (new_model, _) = update(
            model,
            Msg::BannerShow {
                message: "Second".into(),
                variant: BannerVariant::Error,
            },
        );
        assert_eq!(new_model.banner.as_ref().unwrap().message, "Second");
        assert_eq!(
            new_model.banner.as_ref().unwrap().variant,
            BannerVariant::Error
        );
        assert_eq!(new_model.input_stack.len(), initial_stack_len);
    }

    #[test]
    fn banner_dismiss_clears_banner() {
        use super::super::components::banner::BannerVariant;
        let model = Model::initial();
        let initial_stack_len = model.input_stack.len();

        // Show a banner
        let (model, _) = update(
            model,
            Msg::BannerShow {
                message: "Test".into(),
                variant: BannerVariant::Success,
            },
        );
        assert!(model.banner.is_some());

        // Dismiss it
        let (new_model, cmds) = update(model, Msg::BannerDismiss);
        assert!(new_model.banner.is_none());
        assert_eq!(new_model.input_stack.len(), initial_stack_len);
        assert!(cmds.is_empty());
    }

    #[test]
    fn banner_dismiss_when_no_banner_is_noop() {
        let model = Model::initial();
        let initial_stack_len = model.input_stack.len();
        let (new_model, cmds) = update(model, Msg::BannerDismiss);
        assert!(new_model.banner.is_none());
        assert_eq!(new_model.input_stack.len(), initial_stack_len);
        assert!(cmds.is_empty());
    }

    #[test]
    fn banner_auto_dismiss_on_tick_for_expired_success() {
        use super::super::components::banner::BannerVariant;
        let mut model = Model::initial();
        // Set a success banner that was created 10 seconds ago (expired).
        model.banner = Some(BannerModel {
            message: "Old success".into(),
            variant: BannerVariant::Success,
            created_at: Instant::now() - std::time::Duration::from_secs(10),
        });

        let (new_model, _) = update(model, Msg::Tick);
        assert!(new_model.banner.is_none());
    }

    #[test]
    fn banner_no_auto_dismiss_for_error() {
        use super::super::components::banner::BannerVariant;
        let mut model = Model::initial();
        // Set an error banner that was created 10 seconds ago.
        model.banner = Some(BannerModel {
            message: "Error!".into(),
            variant: BannerVariant::Error,
            created_at: Instant::now() - std::time::Duration::from_secs(10),
        });

        let (new_model, _) = update(model, Msg::Tick);
        // Error banners are sticky — should not be dismissed.
        assert!(new_model.banner.is_some());
    }

    #[test]
    fn banner_no_auto_dismiss_for_fresh_success() {
        use super::super::components::banner::BannerVariant;
        let mut model = Model::initial();
        // Set a success banner that was just created (not expired).
        model.banner = Some(BannerModel {
            message: "Fresh".into(),
            variant: BannerVariant::Success,
            created_at: Instant::now(),
        });

        let (new_model, _) = update(model, Msg::Tick);
        // Not expired yet — should remain.
        assert!(new_model.banner.is_some());
    }

    #[test]
    fn status_show_sets_status() {
        let model = Model::initial();
        let (new_model, cmds) = update(model, Msg::StatusShow("Loading...".into()));
        assert!(new_model.status.is_some());
        assert_eq!(new_model.status.as_ref().unwrap().text, "Loading...");
        assert!(cmds.is_empty());
    }

    #[test]
    fn status_show_replaces_existing() {
        let model = Model::initial();
        let (model, _) = update(model, Msg::StatusShow("First".into()));
        let (new_model, _) = update(model, Msg::StatusShow("Second".into()));
        assert_eq!(new_model.status.as_ref().unwrap().text, "Second");
    }

    #[test]
    fn status_clear_removes_status() {
        let model = Model::initial();
        let (model, _) = update(model, Msg::StatusShow("Active".into()));
        assert!(model.status.is_some());
        let (new_model, cmds) = update(model, Msg::StatusClear);
        assert!(new_model.status.is_none());
        assert!(cmds.is_empty());
    }

    #[test]
    fn status_clear_when_no_status_is_noop() {
        let model = Model::initial();
        let (new_model, cmds) = update(model, Msg::StatusClear);
        assert!(new_model.status.is_none());
        assert!(cmds.is_empty());
    }

    #[test]
    fn enter_key_dismisses_banner_via_handler() {
        use super::super::components::banner::BannerVariant;
        let model = Model::initial();
        // Show a banner
        let (model, _) = update(
            model,
            Msg::BannerShow {
                message: "Test".into(),
                variant: BannerVariant::Error,
            },
        );
        assert!(model.banner.is_some());

        // Press Enter — dispatch_banner_key should produce BannerDismiss
        let key = make_key(KeyCode::Enter, KeyModifiers::NONE);
        let (new_model, _) = update(model, Msg::KeyPressed(key));
        assert!(new_model.banner.is_none());
    }

    #[test]
    fn esc_key_dismisses_banner_via_handler() {
        use super::super::components::banner::BannerVariant;
        let model = Model::initial();
        // Show a banner
        let (model, _) = update(
            model,
            Msg::BannerShow {
                message: "Test".into(),
                variant: BannerVariant::Success,
            },
        );

        // Press Esc — dispatch_banner_key should capture it (not GlobalHandler's Esc→Pop)
        let key = make_key(KeyCode::Esc, KeyModifiers::NONE);
        let (new_model, _) = update(model, Msg::KeyPressed(key));
        assert!(new_model.banner.is_none());
    }

    // ── Ticket operation tests ──────────────────────────────────────

    #[test]
    fn ticket_op_close_sets_status_and_produces_cmd() {
        use crate::msg::TicketOpMsg;
        let model = Model::initial();
        let (new_model, cmds) = update(
            model,
            Msg::TicketOp(TicketOpMsg::Close {
                ticket_id: "ur-xyz".into(),
            }),
        );
        assert!(new_model.status.is_some());
        assert!(new_model.status.as_ref().unwrap().text.contains("Closing"));
        assert!(cmds.iter().any(|c| matches!(c, Cmd::TicketOp(_))));
    }

    #[test]
    fn ticket_op_force_close_sets_status() {
        use crate::msg::TicketOpMsg;
        let model = Model::initial();
        let (new_model, cmds) = update(
            model,
            Msg::TicketOp(TicketOpMsg::ForceClose {
                ticket_id: "ur-fc".into(),
            }),
        );
        assert!(new_model.status.is_some());
        assert!(
            new_model
                .status
                .as_ref()
                .unwrap()
                .text
                .contains("Force-closing")
        );
        assert!(cmds.iter().any(|c| matches!(c, Cmd::TicketOp(_))));
    }

    #[test]
    fn ticket_op_set_priority_sets_status() {
        use crate::msg::TicketOpMsg;
        let model = Model::initial();
        let (new_model, cmds) = update(
            model,
            Msg::TicketOp(TicketOpMsg::SetPriority {
                ticket_id: "ur-pri".into(),
                priority: 2,
            }),
        );
        assert!(new_model.status.is_some());
        assert!(new_model.status.as_ref().unwrap().text.contains("P2"));
        assert!(cmds.iter().any(|c| matches!(c, Cmd::TicketOp(_))));
    }

    #[test]
    fn ticket_op_create_sets_status() {
        use crate::msg::{PendingTicket, TicketOpMsg};
        let model = Model::initial();
        let (new_model, cmds) = update(
            model,
            Msg::TicketOp(TicketOpMsg::Create {
                pending: PendingTicket {
                    project: "ur".into(),
                    title: "Test ticket".into(),
                    ticket_type: "code".into(),
                    priority: 0,
                    body: String::new(),
                    parent_id: None,
                    branch: None,
                    meta: Default::default(),
                },
            }),
        );
        assert!(new_model.status.is_some());
        assert!(new_model.status.as_ref().unwrap().text.contains("Creating"));
        assert!(cmds.iter().any(|c| matches!(c, Cmd::TicketOp(_))));
    }

    // ── Ticket operation result tests ───────────────────────────────

    #[test]
    fn ticket_op_result_closed_success_shows_banner() {
        use super::super::components::banner::BannerVariant;
        use crate::msg::TicketOpResultMsg;
        let model = Model::initial();
        let (new_model, _) = update(
            model,
            Msg::TicketOpResult(TicketOpResultMsg::Closed {
                result: Ok("ur-abc → closed".into()),
            }),
        );
        assert!(new_model.banner.is_some());
        assert_eq!(
            new_model.banner.as_ref().unwrap().variant,
            BannerVariant::Success
        );
    }

    #[test]
    fn ticket_op_result_force_closed_success_is_silent() {
        use crate::msg::TicketOpResultMsg;
        let model = Model::initial();
        let (new_model, _) = update(
            model,
            Msg::TicketOpResult(TicketOpResultMsg::ForceClosed {
                result: Ok("ur-abc → closed (force)".into()),
            }),
        );
        // Force close success is silent (no banner).
        assert!(new_model.banner.is_none());
        assert!(new_model.status.is_none());
    }

    #[test]
    fn ticket_op_result_force_closed_error_shows_banner() {
        use super::super::components::banner::BannerVariant;
        use crate::msg::TicketOpResultMsg;
        let model = Model::initial();
        let (new_model, _) = update(
            model,
            Msg::TicketOpResult(TicketOpResultMsg::ForceClosed {
                result: Err("rpc failed".into()),
            }),
        );
        assert!(new_model.banner.is_some());
        assert_eq!(
            new_model.banner.as_ref().unwrap().variant,
            BannerVariant::Error
        );
    }

    #[test]
    fn ticket_op_result_priority_set_success_is_silent() {
        use crate::msg::TicketOpResultMsg;
        let model = Model::initial();
        let (new_model, _) = update(
            model,
            Msg::TicketOpResult(TicketOpResultMsg::PrioritySet {
                result: Ok("Priority set to P2 for ur-abc".into()),
            }),
        );
        // Priority set success is silent.
        assert!(new_model.banner.is_none());
    }

    #[test]
    fn ticket_op_result_priority_set_error_shows_banner() {
        use super::super::components::banner::BannerVariant;
        use crate::msg::TicketOpResultMsg;
        let model = Model::initial();
        let (new_model, _) = update(
            model,
            Msg::TicketOpResult(TicketOpResultMsg::PrioritySet {
                result: Err("update failed".into()),
            }),
        );
        assert!(new_model.banner.is_some());
        assert_eq!(
            new_model.banner.as_ref().unwrap().variant,
            BannerVariant::Error
        );
    }

    #[test]
    fn ticket_op_result_created_success_shows_banner() {
        use super::super::components::banner::BannerVariant;
        use crate::msg::TicketOpResultMsg;
        let model = Model::initial();
        let (new_model, _) = update(
            model,
            Msg::TicketOpResult(TicketOpResultMsg::Created {
                result: Ok("Created ur-new".into()),
                pending: None,
            }),
        );
        assert!(new_model.banner.is_some());
        assert_eq!(
            new_model.banner.as_ref().unwrap().variant,
            BannerVariant::Success
        );
    }

    #[test]
    fn ticket_op_result_created_error_shows_banner_and_action_menu() {
        use super::super::components::banner::BannerVariant;
        use crate::model::ActiveOverlay;
        use crate::msg::{PendingTicket, TicketOpResultMsg};
        let model = Model::initial();
        let pending = PendingTicket {
            project: "ur".into(),
            title: "Test ticket".into(),
            ticket_type: "code".into(),
            priority: 0,
            body: "Some body".into(),
            parent_id: None,
            branch: None,
            meta: Default::default(),
        };
        let (new_model, _) = update(
            model,
            Msg::TicketOpResult(TicketOpResultMsg::Created {
                result: Err("connection refused".into()),
                pending: Some(pending),
            }),
        );
        // Error banner is shown
        assert!(new_model.banner.is_some());
        assert_eq!(
            new_model.banner.as_ref().unwrap().variant,
            BannerVariant::Error
        );
        // Create action menu is re-opened with the preserved pending ticket
        assert!(matches!(
            new_model.active_overlay,
            Some(ActiveOverlay::CreateActionMenu { .. })
        ));
    }

    #[test]
    fn ticket_op_result_created_error_without_pending_shows_only_banner() {
        use super::super::components::banner::BannerVariant;
        use crate::msg::TicketOpResultMsg;
        let model = Model::initial();
        let (new_model, _) = update(
            model,
            Msg::TicketOpResult(TicketOpResultMsg::Created {
                result: Err("connection refused".into()),
                pending: None,
            }),
        );
        assert!(new_model.banner.is_some());
        assert_eq!(
            new_model.banner.as_ref().unwrap().variant,
            BannerVariant::Error
        );
        assert!(new_model.active_overlay.is_none());
    }

    #[test]
    fn ticket_op_result_clears_status_before_banner() {
        use crate::msg::TicketOpResultMsg;
        // Set a status first, then handle a result.
        let model = Model::initial();
        let (model, _) = update(model, Msg::StatusShow("In progress...".into()));
        assert!(model.status.is_some());

        let (new_model, _) = update(
            model,
            Msg::TicketOpResult(TicketOpResultMsg::Closed {
                result: Ok("Done".into()),
            }),
        );
        assert!(new_model.status.is_none());
    }

    // --- Project filter tests for handle_ui_event ---

    #[test]
    fn ui_event_project_filter_drops_non_matching_events() {
        let mut model = Model::initial();
        model.project_filter = Some("ur".to_string());

        let msg = Msg::UiEvent(vec![UiEventItem {
            entity_type: "ticket".to_string(),
            entity_id: "other-abc".to_string(),
        }]);
        let (new_model, cmds) = update(model, msg);

        // Filtered event should not mark any tabs dirty.
        assert!(new_model.ui_event_throttle.dirty.is_empty());
        assert!(cmds.is_empty());
    }

    #[test]
    fn ui_event_project_filter_keeps_matching_events() {
        let mut model = Model::initial();
        model.project_filter = Some("ur".to_string());

        let msg = Msg::UiEvent(vec![UiEventItem {
            entity_type: "ticket".to_string(),
            entity_id: "ur-abc".to_string(),
        }]);
        let (new_model, cmds) = update(model, msg);

        // Matching event should flush (no prior cooldown) and produce fetch cmds.
        assert!(new_model.ui_event_throttle.dirty.is_empty());
        assert!(!cmds.is_empty());
    }

    #[test]
    fn ui_event_no_project_filter_keeps_all_events() {
        let model = Model::initial();
        assert!(model.project_filter.is_none());

        let msg = Msg::UiEvent(vec![
            UiEventItem {
                entity_type: "ticket".to_string(),
                entity_id: "other-abc".to_string(),
            },
            UiEventItem {
                entity_type: "ticket".to_string(),
                entity_id: "ur-xyz".to_string(),
            },
        ]);
        let (new_model, cmds) = update(model, msg);

        // Both events should pass through; throttle flushed (Tickets tab active).
        assert!(new_model.ui_event_throttle.dirty.is_empty());
        assert!(!cmds.is_empty());
    }
}
