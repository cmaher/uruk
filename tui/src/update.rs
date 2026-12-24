use std::time::Instant;

use super::cmd::{Cmd, FetchCmd};
use super::components::banner::dispatch_banner_key;
use super::model::ActiveOverlay;
use super::model::{
    BannerModel, LoadState, Model, StatusModel, TicketActivitiesData, TicketDetailData,
    TicketDetailModel, TicketTableModel,
};
use super::msg::{DataMsg, Msg, NavMsg, QueryTarget};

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
        Msg::Resized => (model, vec![]),
        Msg::TableRows { target, rows } => {
            super::components::ticket_table::set_rows(model, target, rows)
        }
        Msg::Data(data_msg) => handle_data(model, *data_msg),
        Msg::Nav(nav_msg) => handle_nav(model, nav_msg),
        Msg::BannerShow { message, variant } => handle_banner_show(model, message, variant),
        Msg::BannerDismiss => handle_banner_dismiss(model),
        Msg::StatusShow(text) => handle_status_show(model, text),
        Msg::StatusClear => handle_status_clear(model),
        Msg::Overlay(overlay_msg) => super::overlay_update::handle_overlay(model, overlay_msg),
        Msg::TicketOp(op_msg) => super::ticket_ops::request(model, op_msg),
        Msg::TicketOpResult(result) => super::ticket_ops::result(model, *result),
        Msg::PlanOp(op) => super::plan_ops::request(model, op),
        Msg::PlanOpResult(result) => super::plan_ops::result(model, *result),
        Msg::Changed { kind, ids } => super::live::changed(model, kind, ids),
        Msg::ChangesDue => super::live::due(model),
        Msg::Live(status) => super::live::status(model, status),
        Msg::ThemeSaved {
            theme,
            previous,
            result,
        } => super::live::theme_saved(model, theme, previous, result),
    }
}

/// Handle a key press event through the priority dispatch chain:
///
/// 0. **Ctrl+C** quits, whatever is open.
/// 1. **Overlay** — if an overlay is active, its component `handle_key` captures
///    the key unconditionally (modal).
/// 2. **Banner** — if a banner is visible, `dispatch_banner_key` gets a chance.
///    If it returns `Some(msg)`, the key is captured; otherwise fall through.
/// 3. **Input stack** — `GlobalHandler`, `MarkdownScrollHandler`, etc.
/// 4. **Root page** — tab-specific key handling as a final fallback.
fn handle_key(model: Model, key: crossterm::event::KeyEvent) -> (Model, Vec<Cmd>) {
    use crossterm::event::{KeyCode, KeyModifiers};
    // 0. Ctrl+C quits, even from an overlay (a text input does not type it).
    if key.modifiers.contains(KeyModifiers::CONTROL) && key.code == KeyCode::Char('c') {
        return update(model, Msg::Quit);
    }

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
        project_picker, settings_overlay, text_input, type_menu,
    };

    match overlay {
        ActiveOverlay::PriorityPicker { .. } => priority_picker::handle_key(key),
        ActiveOverlay::TypeMenu { .. } => type_menu::handle_key(key),
        ActiveOverlay::GotoMenu { .. } => goto_menu::handle_key(key),
        ActiveOverlay::ViewPicker { .. } => super::components::view_picker::handle_key(key),
        ActiveOverlay::TextInput { .. } => text_input::handle_key(key),
        ActiveOverlay::ForceCloseConfirm { .. } => force_close_confirm::handle_key(key),
        ActiveOverlay::CreateActionMenu { .. } => create_action_menu::handle_key(key),
        ActiveOverlay::ProjectPicker { .. } => project_picker::handle_key(key),
        ActiveOverlay::Settings { .. } => settings_overlay::handle_key(key),
        ActiveOverlay::Help => help_overlay::handle_key(key),
        ActiveOverlay::StatusPicker { .. } => super::components::status_picker::handle_key(key),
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
            super::navigation::PageId::FeatureList => Some(&super::pages::features_list::HANDLER),
            super::navigation::PageId::FeatureDetail { .. } => {
                Some(&super::pages::feature_detail::HANDLER)
            }
            super::navigation::PageId::QueueList => Some(&super::pages::queue_list::QueueHandler),
            super::navigation::PageId::RoadmapList => Some(&super::pages::roadmaps_list::HANDLER),
            super::navigation::PageId::RoadmapDetail { .. } => {
                Some(&super::pages::roadmap_detail::HANDLER)
            }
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

/// Route a navigation message to the page handler it belongs to, or handle
/// it as a global navigation action (tab switch, push, pop, goto).
fn handle_nav(model: Model, nav_msg: NavMsg) -> (Model, Vec<Cmd>) {
    if let NavMsg::Plan(nav) = nav_msg {
        return handle_plan_nav(model, nav);
    }
    if let NavMsg::Queue(nav) = nav_msg {
        return super::pages::queue_list::handle_nav(model, nav);
    }

    if matches!(
        nav_msg,
        NavMsg::ActivitiesNavigate { .. }
            | NavMsg::ActivitiesPageRight
            | NavMsg::ActivitiesPageLeft
            | NavMsg::ActivitiesCycleFilter
            | NavMsg::ActivitiesRefresh
    ) {
        return handle_activities_nav(model, nav_msg);
    }

    if matches!(
        nav_msg,
        NavMsg::BodyScrollDown | NavMsg::BodyScrollUp | NavMsg::BodyPageDown | NavMsg::BodyPageUp
    ) {
        return handle_body_nav(model, nav_msg);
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
            | NavMsg::TicketListReview
            | NavMsg::TicketListToVerify
            | NavMsg::TicketListGoto
            | NavMsg::TicketListCreate
            | NavMsg::TicketListEdit
            | NavMsg::TicketListType
            | NavMsg::TicketListPickView
            | NavMsg::TicketListEditQuery
            | NavMsg::TicketListPickProject
    ) {
        return super::pages::tickets_list::handle_ticket_table_nav(model, nav_msg);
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
            | NavMsg::TicketDetailReview
            | NavMsg::TicketDetailToVerify
            | NavMsg::TicketDetailGoto
            | NavMsg::TicketDetailToggleClosed
            | NavMsg::TicketDetailOpenDescription
            | NavMsg::TicketDetailOpenActivities
            | NavMsg::TicketDetailCreateChild
            | NavMsg::TicketDetailEdit
            | NavMsg::TicketDetailType
            | NavMsg::TicketDetailAddActivity
            | NavMsg::TicketDetailRank { .. }
    ) {
        return super::pages::ticket_detail::handle_ticket_detail_nav(model, nav_msg);
    }

    handle_global_nav(model, nav_msg)
}

/// Route a feature or roadmap page key to the page showing.
fn handle_plan_nav(model: Model, nav: super::plan::PlanNav) -> (Model, Vec<Cmd>) {
    use super::navigation::PageId;
    use super::pages::{feature_detail, features_list};
    match model.navigation_model.current_page() {
        PageId::FeatureList => {
            super::pages::plan_list::handle_nav(model, &features_list::PAGE, nav)
        }
        PageId::FeatureDetail { .. } => feature_detail::handle_nav(model, nav),
        PageId::RoadmapList => {
            super::pages::plan_list::handle_nav(model, &super::pages::roadmaps_list::PAGE, nav)
        }
        PageId::RoadmapDetail { .. } => super::pages::roadmap_detail::handle_nav(model, nav),
        _ => (model, vec![]),
    }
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
pub(crate) fn activities_fetch_cmd(am: &super::model::TicketActivitiesModel) -> Cmd {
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

/// Handle a tick: auto-dismiss expired banners.
fn handle_tick(mut model: Model) -> (Model, Vec<Cmd>) {
    if model.banner.as_ref().is_some_and(|b| b.is_expired()) {
        model.banner = None;
    }
    (model, vec![])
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
        DataMsg::TicketsQueried {
            target: QueryTarget::Feature { feature_id },
            offset,
            result,
            ..
        } => {
            return super::pages::feature_detail::apply_tickets(model, &feature_id, offset, result);
        }
        msg @ (DataMsg::FeaturesLoaded { .. }
        | DataMsg::FeatureLoaded { .. }
        | DataMsg::RoadmapsLoaded { .. }
        | DataMsg::RoadmapLoaded { .. }) => return handle_plan_data(model, msg),
        DataMsg::QueuesLoaded(result) => {
            return super::pages::queue_list::apply_queues(model, result);
        }
        DataMsg::QueueItemsLoaded { name, result } => {
            return super::pages::queue_list::apply_items(model, &name, result);
        }
        DataMsg::QueueOpDone(result) => return super::pages::queue_list::op_done(model, result),
        DataMsg::DetailLoaded(result) => {
            if let Ok(detail) = &result {
                super::pages::ticket_body::replace_body(&mut model, &detail.ticket);
            }
            if let Some(ref mut detail_model) = model.ticket_detail {
                match result {
                    // An answer for a ticket this page no longer shows is stale.
                    Ok(detail) if detail.ticket.id != detail_model.ticket_id => {}
                    Ok(detail) => {
                        detail_model.activities = LoadState::Loaded(TicketActivitiesData {
                            activities: detail.activities.clone(),
                        });
                        detail_model.data = LoadState::Loaded(TicketDetailData { detail: *detail });
                    }
                    Err(e) => detail_model.data = LoadState::Error(e),
                }
            }
        }
        DataMsg::EditLoaded(Ok(detail)) => {
            let ticket = Box::new(detail.ticket);
            let cmd = Cmd::EditTicket {
                ticket,
                content: None,
            };
            return (model, vec![cmd]);
        }
        DataMsg::EditLoaded(Err(e)) | DataMsg::CwdResolved(Err(e)) => {
            let variant = super::components::banner::BannerVariant::Error;
            return update(
                model,
                Msg::BannerShow {
                    message: e,
                    variant,
                },
            );
        }
        DataMsg::CwdResolved(Ok(project)) => {
            model.ticket_list.scope.clone_from(&project);
            model.default_project = project;
        }
        DataMsg::SettingsLoaded(result) => return super::live::settings_loaded(model, result),
        DataMsg::ProjectsLoaded(result) => {
            return super::components::project_picker::apply_projects(model, result);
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

/// Route fetched features and roadmaps to the list or detail page they fill.
fn handle_plan_data(model: Model, data_msg: DataMsg) -> (Model, Vec<Cmd>) {
    use super::pages::{feature_detail, features_list, roadmap_detail, roadmaps_list};
    match data_msg {
        DataMsg::FeaturesLoaded {
            roadmap: None,
            result,
        } => super::pages::plan_list::apply(model, &features_list::PAGE, result),
        DataMsg::FeaturesLoaded {
            roadmap: Some(id),
            result,
        } => roadmap_detail::apply_features(model, &id, result),
        DataMsg::RoadmapsLoaded {
            parent: None,
            result,
        } => roadmaps_list::apply(model, result),
        DataMsg::RoadmapsLoaded {
            parent: Some(id),
            result,
        } => roadmap_detail::apply_children(model, &id, result),
        DataMsg::RoadmapLoaded { id, result } => roadmap_detail::apply_roadmap(model, &id, result),
        DataMsg::FeatureLoaded { id, result } => feature_detail::apply_feature(model, &id, result),
        _ => (model, vec![]),
    }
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
        .is_some_and(|d| d.show_closed);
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
    use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};

    use super::*;
    use crate::msg::OverlayMsg;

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
        let key = KeyEvent::new(KeyCode::Char('c'), KeyModifiers::CONTROL);
        let (new_model, cmds) = update(model, Msg::KeyPressed(key));
        assert!(new_model.should_quit);
        assert!(cmds.iter().any(|c| matches!(c, Cmd::Quit)));
    }

    #[test]
    fn tick_is_noop_without_a_banner() {
        let model = Model::initial();
        let (new_model, cmds) = update(model, Msg::Tick);
        assert!(!new_model.should_quit);
        assert!(cmds.is_empty());
    }

    #[test]
    fn regular_key_is_noop() {
        let model = Model::initial();
        let key = KeyEvent::new(KeyCode::Char('a'), KeyModifiers::NONE);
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
        let msg = Msg::Data(Box::new(DataMsg::DetailLoaded(Ok(Box::new(
            crate::test_support::detail("ur-abc", "ur"),
        )))));
        let (new_model, _) = update(model, msg);
        let detail = new_model.ticket_detail.unwrap();
        assert!(detail.data.is_loaded());
    }

    #[test]
    fn detail_for_another_ticket_is_ignored() {
        let mut model = Model::initial();
        model.ticket_detail = Some(TicketDetailModel {
            ticket_id: "ur-new".to_string(),
            data: LoadState::Loading,
            activities: LoadState::Loading,
            children_table: TicketTableModel::empty(),
            show_closed: false,
        });
        let stale = crate::test_support::detail("ur-old", "ur");
        let msg = Msg::Data(Box::new(DataMsg::DetailLoaded(Ok(Box::new(stale)))));
        let (model, _) = update(model, msg);
        assert!(model.ticket_detail.unwrap().data.is_loading());
    }

    #[test]
    fn detail_load_fetches_the_ticket_once_and_takes_its_activities() {
        let mut model = Model::initial();
        let cmd = start_ticket_detail_fetch(&mut model, "ur-abc".into());
        let Cmd::Batch(cmds) = cmd else {
            panic!("expected a batch")
        };
        let ticket_reads = cmds
            .iter()
            .filter(|c| {
                matches!(
                    c,
                    Cmd::Fetch(FetchCmd::TicketDetail { .. } | FetchCmd::Activities { .. })
                )
            })
            .count();
        assert_eq!(ticket_reads, 1, "{cmds:?}");
        let mut detail = crate::test_support::detail("ur-abc", "ur");
        detail.activities.push(urukui::api::Activity {
            timestamp: String::new(),
            author: "cli".into(),
            message: "hi".into(),
            meta: Default::default(),
        });
        let msg = Msg::Data(Box::new(DataMsg::DetailLoaded(Ok(Box::new(detail)))));
        let (model, _) = update(model, msg);
        let activities = model.ticket_detail.unwrap().activities;
        assert_eq!(activities.data().unwrap().activities.len(), 1);
    }

    #[test]
    fn detail_hides_closed_children_until_toggled() {
        let mut model = Model::initial();
        start_ticket_detail_fetch(&mut model, "ur-abc".into());
        assert!(!model.ticket_detail.as_ref().unwrap().show_closed);

        // Refetching the same ticket keeps the toggle; another ticket resets it.
        model.ticket_detail.as_mut().unwrap().show_closed = true;
        start_ticket_detail_fetch(&mut model, "ur-abc".into());
        assert!(model.ticket_detail.as_ref().unwrap().show_closed);
        start_ticket_detail_fetch(&mut model, "ur-xyz".into());
        assert!(!model.ticket_detail.unwrap().show_closed);
    }

    #[test]
    fn data_detail_loaded_ignored_when_no_detail_model() {
        let model = Model::initial();
        assert!(model.ticket_detail.is_none());
        let msg = Msg::Data(Box::new(DataMsg::DetailLoaded(Ok(Box::new(
            crate::test_support::detail("ur-abc", "ur"),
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

    fn answer(q: &str) -> Msg {
        Msg::Data(Box::new(DataMsg::TicketsQueried {
            target: QueryTarget::List,
            q: q.into(),
            offset: 0,
            result: Ok((vec![], 0)),
        }))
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
        assert!(matches!(
            cmds[0],
            Cmd::Fetch(FetchCmd::QueryTickets { ref q, offset: 0, .. }) if q == "type:design"
        ));
        let (model, _) = update(model, answer("type:design"));
        assert_eq!(model.ticket_list.active_view.as_ref().unwrap().id, "v2");
        assert_eq!(model.ticket_list.query, "type:design");
    }

    #[test]
    fn query_submit_runs_the_typed_query() {
        let model = Model::initial();
        let (model, _) = update(model, Msg::Nav(NavMsg::TicketListEditQuery));
        let mut model = model;
        for c in "is:ready".chars() {
            model = update(model, Msg::Overlay(OverlayMsg::TextInputChar(c))).0;
        }
        let (model, cmds) = update(model, Msg::Overlay(OverlayMsg::TextInputSubmit));
        assert!(model.active_overlay.is_none());
        assert!(matches!(
            cmds[0],
            Cmd::Fetch(FetchCmd::QueryTickets { ref q, offset: 0, .. }) if q == "is:ready"
        ));
        let (model, _) = update(model, answer("is:ready"));
        assert_eq!(model.ticket_list.query, "is:ready");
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
        assert_eq!(new_model.navigation_model.active_tab, TabId::Queue);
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
        let key = KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE);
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
        let key = KeyEvent::new(KeyCode::Esc, KeyModifiers::NONE);
        let (new_model, _) = update(model, Msg::KeyPressed(key));
        assert!(new_model.banner.is_none());
    }

    #[test]
    fn edit_loaded_opens_the_editor_and_cwd_sets_default_project() {
        let detail = Box::new(crate::test_support::detail("p-1", "p"));
        let msg = Msg::Data(Box::new(DataMsg::EditLoaded(Ok(detail))));
        let (model, cmds) = update(Model::initial(), msg);
        assert!(matches!(cmds[0], Cmd::EditTicket { .. }));
        let msg = Msg::Data(Box::new(DataMsg::CwdResolved(Ok(Some("p".into())))));
        let (model, _) = update(model, msg);
        assert_eq!(model.default_project.as_deref(), Some("p"));
        assert_eq!(model.ticket_list.scope.as_deref(), Some("p"), "list scoped");
    }

    #[test]
    fn ctrl_c_quits_from_any_overlay() {
        let ctrl_c = KeyEvent::new(KeyCode::Char('c'), KeyModifiers::CONTROL);
        let (input, _) = update(model_with_query_input(), Msg::KeyPressed(ctrl_c));
        assert!(input.should_quit);
        assert!(matches!(
            &input.active_overlay,
            Some(ActiveOverlay::TextInput { buffer, .. }) if buffer.is_empty()
        ));
        let (menu, _) = update(Model::initial(), Msg::Overlay(OverlayMsg::OpenViewPicker));
        assert!(menu.active_overlay.is_some());
        assert!(update(menu, Msg::KeyPressed(ctrl_c)).0.should_quit);
        let mut settings = Model::initial();
        settings.open_overlay(crate::components::settings_overlay::build_settings_state(
            None,
        ));
        assert!(update(settings, Msg::KeyPressed(ctrl_c)).0.should_quit);
    }

    fn model_with_query_input() -> Model {
        let open = OverlayMsg::OpenTextInput {
            purpose: crate::model::InputPurpose::Query,
            buffer: String::new(),
        };
        update(Model::initial(), Msg::Overlay(open)).0
    }
}
