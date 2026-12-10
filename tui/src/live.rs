//! Live updates: change events from `/api/events` are merged over
//! [`COALESCE`] and then refetch what's on screen (whole pages, never row
//! patches).

use std::time::Duration;

use urukui::api::ChangeKind;

use super::cmd::{Cmd, FetchCmd};
use super::model::{ChangeBatch, LiveStatus, Model};
use super::msg::Msg;
use super::navigation::PageId;

/// How long change events are collected before one refetch round.
pub const COALESCE: Duration = Duration::from_millis(150);

/// Kinds whose changes can alter what a ticket list or plan page shows.
const DATA_KINDS: [ChangeKind; 4] = [
    ChangeKind::Ticket,
    ChangeKind::Feature,
    ChangeKind::Roadmap,
    ChangeKind::Project,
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
        PageId::TicketActivities { ticket_id, .. } if names(ticket_id) => model
            .ticket_activities
            .as_ref()
            .map_or(Cmd::None, super::update::activities_fetch_cmd),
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::msg::NavMsg;
    use crate::update::update;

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
        assert_eq!(fetched.len(), 1);
        assert!(matches!(
            &fetched[0],
            FetchCmd::QueryTickets { offset: 0, .. }
        ));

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
        }
    }

    #[test]
    fn view_changes_refetch_only_the_views() {
        let msgs = vec![
            change(ChangeKind::Settings, &["theme"]),
            change(ChangeKind::View, &["v-1"]),
            Msg::ChangesDue,
        ];
        let (_, cmds) = send(Model::initial(), msgs);
        let fetched = fetches(&cmds);
        assert!(matches!(fetched.as_slice(), [FetchCmd::Views]));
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
}
