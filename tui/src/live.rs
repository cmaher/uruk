//! Live updates and the shared theme: change events from `/api/events` are
//! merged over [`COALESCE`] and then refetch what's on screen (whole pages,
//! never row patches); the `theme` setting follows `/api/settings`.

use std::time::Duration;

use urukui::api::{ChangeKind, UiSettings};

use super::cmd::{Cmd, FetchCmd};
use super::components::banner::BannerVariant;
use super::model::{ChangeBatch, LiveStatus, Model};
use super::msg::Msg;
use super::navigation::PageId;
use super::update::update;

/// How long change events are collected before one refetch round.
pub const COALESCE: Duration = Duration::from_millis(150);

/// Kinds whose changes can alter what a ticket list or plan page shows.
const DATA_KINDS: [ChangeKind; 5] = [
    ChangeKind::Ticket,
    ChangeKind::Feature,
    ChangeKind::Roadmap,
    ChangeKind::Project,
    ChangeKind::Queue,
];

/// The stream connected or dropped.
pub fn status(mut model: Model, status: LiveStatus) -> (Model, Vec<Cmd>) {
    model.live = status;
    (model, vec![])
}

/// Add a change to the open window, opening one (and its timer) if none is.
pub fn changed(mut model: Model, kind: ChangeKind, ids: Vec<String>) -> (Model, Vec<Cmd>) {
    let cmds = match model.changes {
        Some(_) => vec![],
        None => vec![Cmd::After {
            delay: COALESCE,
            msg: Box::new(Msg::ChangesDue),
        }],
    };
    let batch = model.changes.get_or_insert_with(ChangeBatch::new);
    batch.entry(kind).or_default().extend(ids);
    (model, cmds)
}

/// The window closed: one refetch per affected piece of visible data.
pub fn due(mut model: Model) -> (Model, Vec<Cmd>) {
    let batch = model.changes.take().unwrap_or_default();
    let everything =
        batch.contains_key(&ChangeKind::Reset) || batch.contains_key(&ChangeKind::Unknown);
    let has = |kind: ChangeKind| everything || batch.contains_key(&kind);
    let mut cmds = vec![page_refetch(&model, &batch, everything)];
    if has(ChangeKind::View) {
        cmds.push(Cmd::Fetch(FetchCmd::Views));
    }
    if has(ChangeKind::Settings) {
        cmds.push(Cmd::Fetch(FetchCmd::Settings));
    }
    if has(ChangeKind::Project) {
        cmds.push(Cmd::Fetch(FetchCmd::Projects));
    }
    cmds.retain(|c| !matches!(c, Cmd::None));
    (model, cmds)
}

/// Refetch the current page when the batch touches it. Ticket pages need
/// their ticket named (ticket events include ancestors and both edge ends);
/// lists and plan pages refetch on any data change.
fn page_refetch(model: &Model, batch: &ChangeBatch, everything: bool) -> Cmd {
    let any_data = everything || DATA_KINDS.iter().any(|k| batch.contains_key(k));
    let names = |id: &str| {
        everything
            || batch
                .get(&ChangeKind::Ticket)
                .is_some_and(|ids| ids.contains(id))
    };
    match model.navigation_model.current_page() {
        PageId::TicketList if any_data => crate::pages::tickets_list::refetch_first_page(model),
        PageId::TicketDetail { ticket_id } if names(ticket_id) => {
            crate::pages::ticket_detail::build_detail_fetch_cmd(model)
        }
        PageId::TicketBody { ticket_id, .. } if names(ticket_id) => {
            Cmd::Fetch(FetchCmd::TicketDetail {
                ticket_id: ticket_id.clone(),
            })
        }
        PageId::TicketActivities { ticket_id, .. } if names(ticket_id) => model
            .ticket_activities
            .as_ref()
            .map_or(Cmd::None, super::update::activities_fetch_cmd),
        PageId::QueueList if any_data => crate::pages::queue_list::fetch_cmd(model),
        PageId::FeatureList
        | PageId::FeatureDetail { .. }
        | PageId::RoadmapList
        | PageId::RoadmapDetail { .. }
            if any_data =>
        {
            crate::plan_ops::page_refresh(model)
        }
        _ => Cmd::None,
    }
}

/// Show the `theme` setting: record it and ask the loop to swap the theme
/// when what shows changes.
pub fn set_theme(model: &mut Model, setting: Option<String>) {
    if model.theme == setting {
        return;
    }
    let shown = crate::theme::setting_name(model.theme.as_deref());
    let next = crate::theme::setting_name(setting.as_deref());
    if shown != next {
        model.pending_theme_swap = Some(next.to_string());
    }
    model.theme = setting;
}

/// Settings fetched. Ignored while a save is in flight (its answer wins);
/// a failed fetch keeps the current theme.
pub fn settings_loaded(mut model: Model, result: Result<UiSettings, String>) -> (Model, Vec<Cmd>) {
    match result {
        Ok(settings) if !model.theme_saving => set_theme(&mut model, settings.theme),
        Ok(_) => {}
        Err(message) => return banner_error(model, message),
    }
    (model, vec![])
}

/// The user picked a theme (`None`: follow the OS): show it at once and
/// save it. Saves go one at a time, so they land in order; a pick made while
/// one is in flight waits (only the latest) until it finishes.
pub fn pick_theme(mut model: Model, theme: Option<String>) -> (Model, Vec<Cmd>) {
    let previous = model.theme.clone();
    set_theme(&mut model, theme.clone());
    if model.theme_saving {
        model.theme_queued = Some(theme);
        return (model, vec![]);
    }
    model.theme_saving = true;
    (model, vec![Cmd::SaveTheme { theme, previous }])
}

/// A save finished. A waiting pick is sent next (to be undone to the
/// server's value if it fails). Otherwise, on success the server's value
/// shows; on error the pick is undone (unless a later pick replaced it) and
/// the settings are refetched so the screen converges. Errors always show.
pub fn theme_saved(
    mut model: Model,
    theme: Option<String>,
    previous: Option<String>,
    result: Result<UiSettings, String>,
) -> (Model, Vec<Cmd>) {
    if let Some(next) = model.theme_queued.take() {
        let (model, mut cmds, previous) = match result {
            Ok(settings) => (model, vec![], settings.theme),
            Err(message) => {
                let (model, cmds) = banner_error(model, message);
                (model, cmds, previous)
            }
        };
        cmds.push(Cmd::SaveTheme {
            theme: next,
            previous,
        });
        return (model, cmds);
    }
    model.theme_saving = false;
    match result {
        Ok(settings) => {
            set_theme(&mut model, settings.theme);
            (model, vec![])
        }
        Err(message) => {
            if model.theme == theme {
                set_theme(&mut model, previous);
            }
            let (model, mut cmds) = banner_error(model, message);
            cmds.push(Cmd::Fetch(FetchCmd::Settings));
            (model, cmds)
        }
    }
}

fn banner_error(model: Model, message: String) -> (Model, Vec<Cmd>) {
    let variant = BannerVariant::Error;
    update(model, Msg::BannerShow { message, variant })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::TicketTableModel;
    use crate::msg::{DataMsg, NavMsg, QueryTarget};

    /// Every fetch in `cmds`, batches flattened.
    fn fetches(cmds: &[Cmd]) -> Vec<FetchCmd> {
        cmds.iter()
            .flat_map(|c| match c {
                Cmd::Fetch(f) => vec![f.clone()],
                Cmd::Batch(inner) => fetches(inner),
                _ => vec![],
            })
            .collect()
    }

    fn send(model: Model, msgs: Vec<Msg>) -> (Model, Vec<Cmd>) {
        msgs.into_iter()
            .fold((model, vec![]), |(m, mut cmds), msg| {
                let (m, more) = update(m, msg);
                cmds.extend(more);
                (m, cmds)
            })
    }

    fn change(kind: ChangeKind, ids: &[&str]) -> Msg {
        Msg::Changed {
            kind,
            ids: ids.iter().map(|s| s.to_string()).collect(),
        }
    }

    /// The model on a ticket's detail page, its open fetches dropped.
    fn on_detail(id: &str) -> Model {
        let page = PageId::TicketDetail {
            ticket_id: id.into(),
        };
        update(Model::initial(), Msg::Nav(NavMsg::Push(page))).0
    }

    /// The table a refresh `target` fills.
    fn table_of<'a>(model: &'a mut Model, target: &QueryTarget) -> &'a mut TicketTableModel {
        match target {
            QueryTarget::List => &mut model.ticket_list.table,
            QueryTarget::Children { .. } => {
                &mut model.ticket_detail.as_mut().unwrap().children_table
            }
            QueryTarget::Feature { .. } => &mut model.feature_detail.as_mut().unwrap().tickets,
        }
    }

    /// 130 of 400 rows loaded, showing page 6 of 20 (rows 100..120): a
    /// change reloads all 130 in one call, and page 6 still shows rows,
    /// even when the reload comes back shorter.
    fn refresh_keeps_the_page_filled(mut model: Model, target: QueryTarget) {
        let table = table_of(&mut model, &target);
        table.apply_page(0, crate::test_support::rows(130), 400);
        table.current_page = 5;
        table.selected_row = 3;
        let msgs = vec![
            change(ChangeKind::Ticket, &["p-1", "t-103"]),
            Msg::ChangesDue,
        ];
        let (model, cmds) = send(model, msgs);
        let queries: Vec<_> = fetches(&cmds)
            .into_iter()
            .filter_map(|f| match f {
                FetchCmd::QueryTickets {
                    target: t,
                    q,
                    offset,
                    limit,
                } if t == target => Some((q, offset, limit)),
                _ => None,
            })
            .collect();
        assert_eq!(queries.len(), 1, "{queries:?}");
        let (q, offset, limit) = queries[0].clone();
        assert_eq!((offset, limit), (0, 130));

        let answer = |rows: usize| {
            Msg::Data(Box::new(DataMsg::TicketsQueried {
                target: target.clone(),
                q: q.clone(),
                offset: 0,
                result: Ok((crate::test_support::rows(rows), 400)),
            }))
        };
        let (mut model, _) = update(model, answer(130));
        let table = table_of(&mut model, &target);
        assert_eq!(table.current_page, 5);
        assert_eq!(table.selected_ticket().unwrap().id, "t-103");

        // A row inserted above: the selection follows its ticket.
        let mut shifted = vec![crate::test_support::row("new", "New")];
        shifted.extend(crate::test_support::rows(130));
        let msg = Msg::Data(Box::new(DataMsg::TicketsQueried {
            target: target.clone(),
            q: q.clone(),
            offset: 0,
            result: Ok((shifted, 401)),
        }));
        let (mut model, _) = update(model, msg);
        let table = table_of(&mut model, &target);
        assert_eq!(table.selected_ticket().unwrap().id, "t-103");
        assert_eq!(table.selected_row, 4);

        // Fewer rows come back: the page clamps to the rows loaded.
        let (mut model, _) = update(model, answer(90));
        let table = table_of(&mut model, &target);
        assert_eq!(table.current_page, 4);
        assert!(!table.page_rows().is_empty());
        assert!(table.selected_ticket().is_some());
    }

    #[test]
    fn live_refresh_keeps_the_ticket_list_page_filled() {
        let mut model = Model::initial();
        model.ticket_list.query = "status:all".into();
        model.ticket_list.data = crate::model::LoadState::Loaded(());
        refresh_keeps_the_page_filled(model, QueryTarget::List);
    }

    #[test]
    fn live_refresh_keeps_the_children_page_filled() {
        let target = QueryTarget::Children {
            ticket_id: "p-1".into(),
        };
        refresh_keeps_the_page_filled(on_detail("p-1"), target);
    }

    #[test]
    fn live_refresh_keeps_the_feature_tickets_page_filled() {
        let page = PageId::FeatureDetail {
            feature_id: "F-1".into(),
        };
        let (model, _) = update(Model::initial(), Msg::Nav(NavMsg::Push(page)));
        let target = QueryTarget::Feature {
            feature_id: "F-1".into(),
        };
        refresh_keeps_the_page_filled(model, target);
    }

    #[test]
    fn a_change_to_the_open_body_page_replaces_its_body() {
        let long: String = (0..100).map(|i| format!("line {i}\n\n")).collect();
        let page = PageId::TicketBody {
            ticket_id: "p-1".into(),
            title: "Old".into(),
            body: long,
        };
        let (mut model, _) = update(Model::initial(), Msg::Nav(NavMsg::Push(page)));
        let scroll = &mut model.ticket_body.as_mut().unwrap().scroll;
        scroll.last_width.set(40);
        scroll.last_body_height.set(10);
        scroll.last_total_lines.set(199);
        scroll.scroll_offset = 80;

        let msgs = vec![change(ChangeKind::Ticket, &["x-1"]), Msg::ChangesDue];
        let (model, cmds) = send(model, msgs);
        assert!(fetches(&cmds).is_empty());

        let msgs = vec![change(ChangeKind::Ticket, &["p-1"]), Msg::ChangesDue];
        let (model, cmds) = send(model, msgs);
        assert!(matches!(
            fetches(&cmds).as_slice(),
            [FetchCmd::TicketDetail { ticket_id }] if ticket_id == "p-1"
        ));

        let mut detail = crate::test_support::detail("p-1", "p");
        detail.ticket.title = "New".into();
        detail.ticket.body = (0..20).map(|i| format!("row {i}\n\n")).collect();
        let msg = Msg::Data(Box::new(DataMsg::DetailLoaded(Ok(Box::new(detail)))));
        let (model, _) = update(model, msg);
        let body = model.ticket_body.as_ref().unwrap();
        assert_eq!(body.title, "New");
        assert!(body.body.starts_with("row 0"));
        // 20 paragraphs render to 20 lines: at most 10 with 10 visible.
        assert_eq!(body.scroll.scroll_offset, 10);
    }

    #[test]
    fn a_burst_opens_one_window_and_refetches_the_list_once() {
        let msgs = vec![
            change(ChangeKind::Ticket, &["t-1"]),
            change(ChangeKind::Ticket, &["t-2"]),
            change(ChangeKind::Project, &["p"]),
        ];
        let (model, cmds) = send(Model::initial(), msgs);
        let timers = cmds
            .iter()
            .filter(|c| matches!(c, Cmd::After { delay, .. } if *delay == COALESCE))
            .count();
        assert_eq!(timers, 1);
        assert!(fetches(&cmds).is_empty());

        let (model, cmds) = update(model, Msg::ChangesDue);
        assert!(model.changes.is_none());
        let fetched = fetches(&cmds);
        assert_eq!(fetched.len(), 2, "the list once, and the projects");
        assert!(matches!(
            &fetched[0],
            FetchCmd::QueryTickets { offset: 0, .. }
        ));
        assert!(matches!(&fetched[1], FetchCmd::Projects));

        // The next change opens a new window.
        let (_, cmds) = update(model, change(ChangeKind::Ticket, &["t-3"]));
        assert!(matches!(cmds.as_slice(), [Cmd::After { .. }]));
    }

    #[test]
    fn detail_refetches_only_when_its_ticket_is_named() {
        let msgs = vec![change(ChangeKind::Ticket, &["x-9"]), Msg::ChangesDue];
        let (_, cmds) = send(on_detail("p-1"), msgs);
        assert!(fetches(&cmds).is_empty());

        let msgs = vec![change(ChangeKind::Ticket, &["c-1", "p-1"]), Msg::ChangesDue];
        let (_, cmds) = send(on_detail("p-1"), msgs);
        let fetched = fetches(&cmds);
        assert!(
            fetched
                .iter()
                .any(|f| matches!(f, FetchCmd::TicketDetail { ticket_id } if ticket_id == "p-1"))
        );
        assert!(
            fetched
                .iter()
                .any(|f| matches!(f, FetchCmd::QueryTickets { .. }))
        );
    }

    #[test]
    fn reset_and_unknown_refetch_everything() {
        for kind in [ChangeKind::Reset, ChangeKind::Unknown] {
            let (_, cmds) = send(on_detail("p-1"), vec![change(kind, &[]), Msg::ChangesDue]);
            let fetched = fetches(&cmds);
            assert!(
                fetched
                    .iter()
                    .any(|f| matches!(f, FetchCmd::TicketDetail { .. }))
            );
            assert!(fetched.iter().any(|f| matches!(f, FetchCmd::Views)));
            assert!(fetched.iter().any(|f| matches!(f, FetchCmd::Settings)));
        }
    }

    #[test]
    fn settings_and_view_changes_refetch_only_those() {
        let msgs = vec![
            change(ChangeKind::Settings, &["theme"]),
            change(ChangeKind::View, &["v-1"]),
            Msg::ChangesDue,
        ];
        let (_, cmds) = send(Model::initial(), msgs);
        let fetched = fetches(&cmds);
        assert_eq!(fetched.len(), 2);
        assert!(matches!(fetched[0], FetchCmd::Views));
        assert!(matches!(fetched[1], FetchCmd::Settings));
    }

    #[test]
    fn project_changes_refetch_the_picker_projects() {
        let msgs = vec![change(ChangeKind::Project, &["web"]), Msg::ChangesDue];
        let (_, cmds) = send(Model::initial(), msgs);
        assert!(
            fetches(&cmds)
                .iter()
                .any(|f| matches!(f, FetchCmd::Projects))
        );
    }

    #[test]
    fn plan_pages_refetch_on_ticket_changes() {
        let mut model = Model::initial();
        let nav = Msg::Nav(NavMsg::TabSwitch(crate::navigation::TabId::Features));
        model = update(model, nav).0;
        let msgs = vec![change(ChangeKind::Ticket, &["t-1"]), Msg::ChangesDue];
        let (_, cmds) = send(model, msgs);
        let fetched = fetches(&cmds);
        assert!(
            fetched
                .iter()
                .any(|f| matches!(f, FetchCmd::Features { roadmap: None }))
        );
    }

    #[test]
    fn live_status_is_recorded() {
        let (model, _) = update(Model::initial(), Msg::Live(LiveStatus::Reconnecting));
        assert_eq!(model.live, LiveStatus::Reconnecting);
    }

    fn settings(theme: Option<&str>) -> Result<UiSettings, String> {
        Ok(UiSettings {
            theme: theme.map(str::to_string),
        })
    }

    fn loaded(model: Model, theme: Option<&str>) -> Model {
        let data = crate::msg::DataMsg::SettingsLoaded(settings(theme));
        update(model, Msg::Data(Box::new(data))).0
    }

    #[test]
    fn loaded_settings_set_the_theme_and_unknown_names_use_the_default() {
        let model = loaded(Model::initial(), Some("dracula"));
        assert_eq!(model.theme.as_deref(), Some("dracula"));
        assert_eq!(model.pending_theme_swap.as_deref(), Some("dracula"));

        let mut model = model;
        model.pending_theme_swap = None;
        let model = loaded(model, Some("from-a-newer-server"));
        assert_eq!(model.theme.as_deref(), Some("from-a-newer-server"));
        assert_eq!(
            model.pending_theme_swap.as_deref(),
            Some(crate::theme::DEFAULT_THEME)
        );

        let mut model = model;
        model.pending_theme_swap = None;
        let model = loaded(model, None);
        assert_eq!(model.theme, None);
        assert_eq!(
            model.pending_theme_swap, None,
            "already showing the default"
        );
    }

    #[test]
    fn picking_a_theme_shows_it_and_saves_it() {
        let model = loaded(Model::initial(), Some("dark"));
        let (model, cmds) = pick_theme(model, Some("dracula".into()));
        assert_eq!(model.theme.as_deref(), Some("dracula"));
        assert_eq!(model.pending_theme_swap.as_deref(), Some("dracula"));
        assert!(matches!(
            cmds.as_slice(),
            [Cmd::SaveTheme { theme, previous }]
                if theme.as_deref() == Some("dracula") && previous.as_deref() == Some("dark")
        ));

        // A fetch landing mid-save is stale.
        let model = loaded(model, Some("dark"));
        assert_eq!(model.theme.as_deref(), Some("dracula"));

        let saved = Msg::ThemeSaved {
            theme: Some("dracula".into()),
            previous: Some("dark".into()),
            result: settings(Some("dracula")),
        };
        let (model, cmds) = update(model, saved);
        assert_eq!(model.theme.as_deref(), Some("dracula"));
        assert!(!model.theme_saving);
        assert!(cmds.is_empty());
        assert!(model.banner.is_none());
    }

    #[test]
    fn a_failed_save_rolls_back_and_refetches() {
        let mut model = loaded(Model::initial(), Some("dark"));
        (model, _) = pick_theme(model, Some("dracula".into()));
        model.pending_theme_swap = None;
        let failed = Msg::ThemeSaved {
            theme: Some("dracula".into()),
            previous: Some("dark".into()),
            result: Err("unreachable".into()),
        };
        let (model, cmds) = update(model, failed);
        assert_eq!(model.theme.as_deref(), Some("dark"));
        assert_eq!(model.pending_theme_swap.as_deref(), Some("dark"));
        assert!(model.banner.is_some());
        assert!(matches!(fetches(&cmds).as_slice(), [FetchCmd::Settings]));
    }

    /// The one save in `cmds`, as (theme, previous).
    fn save_of(cmds: &[Cmd]) -> Option<(Option<String>, Option<String>)> {
        let saves: Vec<_> = cmds
            .iter()
            .filter_map(|c| match c {
                Cmd::SaveTheme { theme, previous } => Some((theme.clone(), previous.clone())),
                _ => None,
            })
            .collect();
        assert!(saves.len() <= 1, "{saves:?}");
        saves.into_iter().next()
    }

    #[test]
    fn a_failed_save_keeps_a_later_pick_and_sends_it() {
        let mut model = loaded(Model::initial(), Some("dark"));
        (model, _) = pick_theme(model, Some("dracula".into()));
        (model, _) = pick_theme(model, Some("nord".into()));
        let failed = Msg::ThemeSaved {
            theme: Some("dracula".into()),
            previous: Some("dark".into()),
            result: Err("boom".into()),
        };
        let (model, cmds) = update(model, failed);
        assert_eq!(model.theme.as_deref(), Some("nord"));
        assert!(model.banner.is_some());
        assert_eq!(
            save_of(&cmds),
            Some((Some("nord".to_string()), Some("dark".to_string())))
        );
    }

    #[test]
    fn rapid_picks_save_one_at_a_time_ending_with_the_last() {
        let names: Vec<String> = crate::theme::BUILTIN_THEME_NAMES[..8]
            .iter()
            .map(|n| n.to_string())
            .collect();
        let mut model = loaded(Model::initial(), Some("dark"));
        let mut in_flight = Vec::new();
        for name in &names {
            let (m, cmds) = pick_theme(model, Some(name.clone()));
            model = m;
            in_flight.extend(save_of(&cmds));
        }
        assert_eq!(in_flight.len(), 1, "one save at a time: {in_flight:?}");
        let mut sent = vec![];
        while let Some((theme, previous)) = in_flight.pop() {
            sent.push(theme.clone().unwrap());
            let saved = Msg::ThemeSaved {
                result: settings(theme.as_deref()),
                theme,
                previous,
            };
            let (m, cmds) = update(model, saved);
            model = m;
            in_flight.extend(save_of(&cmds));
        }
        assert_eq!(sent, vec![names[0].clone(), names[7].clone()]);
        assert_eq!(model.theme.as_deref(), Some(names[7].as_str()));
        assert!(!model.theme_saving);
    }

    /// Following the OS saves null; a failed save restores the theme, also
    /// with a queued pick in between.
    #[test]
    fn following_the_os_saves_null_and_rolls_back_on_error() {
        let model = loaded(Model::initial(), Some("dark"));
        let (model, cmds) = pick_theme(model, None);
        assert_eq!(model.theme, None);
        assert_eq!(
            model.pending_theme_swap.as_deref(),
            Some(crate::theme::DEFAULT_THEME)
        );
        assert_eq!(save_of(&cmds), Some((None, Some("dark".to_string()))));
        let failed = Msg::ThemeSaved {
            theme: None,
            previous: Some("dark".into()),
            result: Err("boom".into()),
        };
        let (model, _) = update(model, failed);
        assert_eq!(model.theme.as_deref(), Some("dark"));

        let (model, _) = pick_theme(model, Some("nord".into()));
        let (model, cmds) = pick_theme(model, None);
        assert!(cmds.is_empty(), "queued behind the nord save");
        let saved = Msg::ThemeSaved {
            theme: Some("nord".into()),
            previous: Some("dark".into()),
            result: settings(Some("nord")),
        };
        let (model, cmds) = update(model, saved);
        assert_eq!(save_of(&cmds), Some((None, Some("nord".to_string()))));
        let failed = Msg::ThemeSaved {
            theme: None,
            previous: Some("nord".into()),
            result: Err("boom".into()),
        };
        let (model, _) = update(model, failed);
        assert_eq!(model.theme.as_deref(), Some("nord"));
        assert!(!model.theme_saving);
    }
}
