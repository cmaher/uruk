//! The Queue tab: one queue's items in order with position, ID, status,
//! leaf counts and title. `K`/`J` move the selected item, `d` removes it,
//! `a` adds a ticket by ID at the end, `[`/`]` cycle queues.

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use ratatui::buffer::Buffer;
use ratatui::layout::{Constraint, Rect};
use urukui::api::{LeafCounts, QueueItem, QueueName, Rank, TicketStatus};

use super::plan_list::{id_width, message, push, show_error, table};
use crate::cmd::{Cmd, FetchCmd};
use crate::context::TuiContext;
use crate::input::{FooterCommand, InputHandler, InputResult};
use crate::model::{ActiveOverlay, InputPurpose, LoadState, Model};
use crate::msg::{Msg, NavMsg};
use crate::navigation::PageId;
use crate::plan::{COMMON_FOOTER, step};

/// The queue shown until another is picked.
pub const DEFAULT_QUEUE: &str = "main";

/// The Queue tab's state: the queue shown, the queues that have items, and
/// the shown queue's items.
#[derive(Debug, Clone)]
pub struct QueueModel {
    pub data: LoadState<()>,
    pub current: String,
    pub queues: Vec<QueueName>,
    pub items: Vec<QueueItem>,
    pub selected: usize,
}

impl QueueModel {
    pub fn empty() -> Self {
        Self {
            data: LoadState::NotLoaded,
            current: DEFAULT_QUEUE.to_string(),
            queues: vec![],
            items: vec![],
            selected: 0,
        }
    }

    fn selected_item(&self) -> Option<&QueueItem> {
        self.items.get(self.selected)
    }
}

/// A key on the Queue page.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum QueueNav {
    Navigate {
        delta: i32,
    },
    Select,
    Refresh,
    /// `K` (-1) or `J` (1).
    Move {
        delta: i32,
    },
    Remove,
    Add,
    /// `[` (-1) or `]` (1).
    Cycle {
        delta: i32,
    },
}

/// A change to a queue, sent to the server.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum QueueOp {
    Add {
        queue: String,
        ticket: String,
    },
    Remove {
        queue: String,
        ticket: String,
    },
    Move {
        queue: String,
        ticket: String,
        rank: Rank,
    },
}

impl QueueOp {
    pub fn queue(&self) -> &str {
        match self {
            Self::Add { queue, .. } | Self::Remove { queue, .. } | Self::Move { queue, .. } => {
                queue
            }
        }
    }
}

pub struct QueueHandler;

fn queue_key(key: KeyEvent) -> Option<QueueNav> {
    let plain = key.modifiers == KeyModifiers::NONE;
    let nav = match key.code {
        KeyCode::Char('k') | KeyCode::Up if plain => QueueNav::Navigate { delta: -1 },
        KeyCode::Char('j') | KeyCode::Down if plain => QueueNav::Navigate { delta: 1 },
        KeyCode::Char(' ') | KeyCode::Enter if plain => QueueNav::Select,
        KeyCode::Char('r') if plain => QueueNav::Refresh,
        KeyCode::Char('d') if plain => QueueNav::Remove,
        KeyCode::Char('a') if plain => QueueNav::Add,
        KeyCode::Char('[') if plain => QueueNav::Cycle { delta: -1 },
        KeyCode::Char(']') if plain => QueueNav::Cycle { delta: 1 },
        KeyCode::Char('K') => QueueNav::Move { delta: -1 },
        KeyCode::Char('J') => QueueNav::Move { delta: 1 },
        _ => return None,
    };
    Some(nav)
}

impl InputHandler for QueueHandler {
    fn handle_key(&self, key: KeyEvent) -> InputResult {
        match queue_key(key) {
            Some(nav) => InputResult::Capture(Msg::Nav(NavMsg::Queue(nav))),
            None => InputResult::Bubble,
        }
    }

    fn footer_commands(&self) -> Vec<FooterCommand> {
        let keys = [
            ("J/K", "Reorder", false),
            ("a", "Add", false),
            ("d", "Remove", false),
            ("r", "Refresh", false),
            ("[/]", "Queue", false),
            COMMON_FOOTER[0],
            COMMON_FOOTER[1],
        ];
        keys.iter()
            .map(|(key, description, common)| FooterCommand {
                key_label: key.to_string(),
                description: description.to_string(),
                common: *common,
            })
            .collect()
    }

    fn name(&self) -> &str {
        "queue_list"
    }
}

/// The queue names and the shown queue's items.
pub fn fetch_cmd(model: &Model) -> Cmd {
    Cmd::batch(vec![
        Cmd::Fetch(FetchCmd::Queues),
        Cmd::Fetch(FetchCmd::QueueItems {
            name: model.queue.current.clone(),
        }),
    ])
}

/// Page init: refetch, keeping the rows on screen once loaded.
pub fn start_fetch(model: &mut Model) -> Cmd {
    if !model.queue.data.is_loaded() {
        model.queue.data = LoadState::Loading;
    }
    fetch_cmd(model)
}

pub fn apply_queues(mut model: Model, result: Result<Vec<QueueName>, String>) -> (Model, Vec<Cmd>) {
    match result {
        Ok(queues) => {
            model.queue.queues = queues;
            (model, vec![])
        }
        Err(message) => show_error(model, message),
    }
}

/// Apply fetched items; an answer for a queue no longer shown is stale.
pub fn apply_items(
    mut model: Model,
    name: &str,
    result: Result<Vec<QueueItem>, String>,
) -> (Model, Vec<Cmd>) {
    if name != model.queue.current {
        return (model, vec![]);
    }
    let queue = &mut model.queue;
    match result {
        Ok(items) => {
            let keep = queue.selected_item().map(|i| i.id.clone());
            let at = keep.and_then(|id| items.iter().position(|i| i.id == id));
            queue.selected = at.unwrap_or(queue.selected.min(items.len().saturating_sub(1)));
            queue.items = items;
            queue.data = LoadState::Loaded(());
            (model, vec![])
        }
        Err(message) => {
            if !queue.data.is_loaded() {
                queue.data = LoadState::Error(message.clone());
            }
            show_error(model, message)
        }
    }
}

/// A change finished: show an error, then refetch either way.
pub fn op_done(model: Model, result: Result<(), String>) -> (Model, Vec<Cmd>) {
    let refetch = fetch_cmd(&model);
    let (model, mut cmds) = match result {
        Ok(()) => (model, vec![]),
        Err(message) => show_error(model, message),
    };
    cmds.push(refetch);
    (model, cmds)
}

pub fn handle_nav(mut model: Model, nav: QueueNav) -> (Model, Vec<Cmd>) {
    let queue = model.queue.current.clone();
    let selected = model.queue.selected_item().map(|i| i.id.clone());
    match nav {
        QueueNav::Navigate { delta } => {
            let q = &mut model.queue;
            q.selected = step(q.selected, q.items.len(), delta);
            (model, vec![])
        }
        QueueNav::Refresh => {
            let cmd = fetch_cmd(&model);
            (model, vec![cmd])
        }
        QueueNav::Select => match selected {
            Some(ticket_id) => push(model, PageId::TicketDetail { ticket_id }),
            None => (model, vec![]),
        },
        QueueNav::Remove => {
            let cmds = selected.map(|ticket| Cmd::QueueOp(QueueOp::Remove { queue, ticket }));
            (model, cmds.into_iter().collect())
        }
        QueueNav::Move { delta } => {
            let request = move_request(&model.queue, delta);
            let cmds = request.map(|(ticket, rank)| {
                Cmd::QueueOp(QueueOp::Move {
                    queue,
                    ticket,
                    rank,
                })
            });
            (model, cmds.into_iter().collect())
        }
        QueueNav::Add => {
            let purpose = InputPurpose::QueueAdd { queue };
            let buffer = String::new();
            model.open_overlay(ActiveOverlay::TextInput { purpose, buffer });
            (model, vec![])
        }
        QueueNav::Cycle { delta } => cycle(model, delta),
    }
}

/// The selected item and the placement that moves it one row up (`delta < 0`)
/// or down: before the previous or after the next item. `None` at either end.
fn move_request(queue: &QueueModel, delta: i32) -> Option<(String, Rank)> {
    let item = queue.selected_item()?;
    let rank = if delta < 0 {
        Rank::Before(queue.items.get(queue.selected.checked_sub(1)?)?.id.clone())
    } else {
        Rank::After(queue.items.get(queue.selected + 1)?.id.clone())
    };
    Some((item.id.clone(), rank))
}

/// Show the previous or next queue (wrapping); with the shown queue not
/// among the named ones, the last or the first.
fn cycle(mut model: Model, delta: i32) -> (Model, Vec<Cmd>) {
    let queue = &mut model.queue;
    let count = queue.queues.len();
    let at = queue.queues.iter().position(|q| q.name == queue.current);
    let next = match (at, delta < 0) {
        (_, _) if count == 0 || (count == 1 && at == Some(0)) => return (model, vec![]),
        (Some(i), true) => (i + count - 1) % count,
        (Some(i), false) => (i + 1) % count,
        (None, true) => count - 1,
        (None, false) => 0,
    };
    queue.current = queue.queues[next].name.clone();
    queue.items.clear();
    queue.selected = 0;
    queue.data = LoadState::Loading;
    let cmd = fetch_cmd(&model);
    (model, vec![cmd])
}

/// Enter in the add prompt: add the ticket named by `text` at the end.
pub fn add_submitted(model: Model, queue: String, text: &str) -> (Model, Vec<Cmd>) {
    let ticket = text.trim().to_string();
    if ticket.is_empty() {
        return (model, vec![]);
    }
    (model, vec![Cmd::QueueOp(QueueOp::Add { queue, ticket })])
}

fn status_name(status: TicketStatus) -> &'static str {
    match status {
        TicketStatus::Open => "open",
        TicketStatus::InProgress => "in progress",
        TicketStatus::InReview => "in review",
        TicketStatus::ToVerify => "to verify",
        TicketStatus::Closed => "closed",
        TicketStatus::Unknown => "unknown",
    }
}

/// `ready/blocked/in progress/in review/stale/to verify` leaf counts.
fn counts_cell(c: &LeafCounts) -> String {
    format!(
        "{}/{}/{}/{}/{}/{}",
        c.ready, c.blocked, c.in_progress, c.in_review, c.stale, c.to_verify
    )
}

pub fn render(area: Rect, buf: &mut Buffer, ctx: &TuiContext, model: &Model) {
    let queue = &model.queue;
    match &queue.data {
        LoadState::Error(e) => message(area, buf, ctx, &format!("Error: {e}")),
        LoadState::NotLoaded | LoadState::Loading => message(area, buf, ctx, "Loading..."),
        LoadState::Loaded(()) if queue.items.is_empty() => {
            message(area, buf, ctx, &format!("Queue {} is empty", queue.current));
        }
        LoadState::Loaded(()) => {
            let items = &queue.items;
            let columns = [
                ("#", Constraint::Length(4)),
                ("ID", id_width(items.iter().map(|i| i.id.as_str()), 8)),
                ("Status", Constraint::Length(12)),
                ("Ready/blk/wip/rev/stale/ver", Constraint::Length(28)),
                ("Title", Constraint::Fill(1)),
            ];
            let rows = items.iter().map(|i| {
                vec![
                    i.position.to_string(),
                    i.id.clone(),
                    status_name(i.status).to_string(),
                    counts_cell(&i.counts),
                    i.title.clone(),
                ]
            });
            let mut table = table(&columns, rows.collect());
            table.selected = Some(queue.selected);
            table.page_info = Some(info(queue));
            table.render(area, buf, ctx);
        }
    }
}

/// `main (1/3) · 5 items`; the position among the queues is left out when
/// the shown queue is not named (a queue with no items at all is not listed;
/// one whose items are all closed is, with 0 items).
fn info(queue: &QueueModel) -> String {
    let items = format!("{} items", queue.items.len());
    let at = queue.queues.iter().position(|q| q.name == queue.current);
    match at {
        Some(i) => format!(
            "{} ({}/{}) · {items}",
            queue.current,
            i + 1,
            queue.queues.len()
        ),
        None => format!("{} · {items}", queue.current),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cmd::Cmd;
    use crate::msg::DataMsg;
    use crate::navigation::TabId;
    use crate::pages::plan_list::buffer_text;
    use crate::update::update;
    use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};

    fn item(id: &str, position: u32) -> QueueItem {
        QueueItem {
            id: id.into(),
            title: format!("Title {id}"),
            status: TicketStatus::InProgress,
            position,
            project: "uruk".into(),
            counts: LeafCounts {
                ready: 3,
                blocked: 1,
                ..LeafCounts::default()
            },
        }
    }

    fn initial_on_queue() -> Model {
        let mut model = Model::initial();
        model.navigation_model.active_tab = TabId::Queue;
        model
    }

    fn names(spec: &[(&str, u32)]) -> Vec<QueueName> {
        spec.iter()
            .map(|(n, items)| QueueName {
                name: n.to_string(),
                items: *items,
            })
            .collect()
    }

    fn loaded() -> Model {
        let mut model = Model::initial();
        model.navigation_model.active_tab = TabId::Queue;
        let items = vec![item("u-1", 1), item("u-2", 2), item("u-3", 3)];
        let (model, _) = apply_items(model, "main", Ok(items));
        apply_queues(model, Ok(names(&[("main", 3), ("other", 1)]))).0
    }

    fn press(model: Model, code: KeyCode) -> (Model, Vec<Cmd>) {
        let key = KeyEvent::new(code, KeyModifiers::NONE);
        update(model, Msg::KeyPressed(key))
    }

    fn ops(cmds: &[Cmd]) -> Vec<QueueOp> {
        cmds.iter()
            .filter_map(|c| match c {
                Cmd::QueueOp(op) => Some(op.clone()),
                _ => None,
            })
            .collect()
    }

    fn fetches(cmds: &[Cmd]) -> Vec<FetchCmd> {
        cmds.iter()
            .flat_map(|c| match c {
                Cmd::Fetch(f) => vec![f.clone()],
                Cmd::Batch(inner) => fetches(inner),
                _ => vec![],
            })
            .collect()
    }

    #[test]
    fn renders_rows_with_position_status_counts_and_title() {
        let area = Rect::new(0, 0, 100, 8);
        let mut buf = Buffer::empty(area);
        render(area, &mut buf, &TuiContext::default(), &loaded());
        let text = buffer_text(&buf);
        for needle in [
            "u-2",
            "in progress",
            "3/1/0/0/0/0",
            "Title u-3",
            "main (1/2)",
        ] {
            assert!(text.contains(needle), "{needle} missing in {text}");
        }
    }

    #[test]
    fn renders_loading_empty_and_error_states() {
        let area = Rect::new(0, 0, 40, 4);
        let ctx = TuiContext::default();
        let show = |model: &Model| {
            let mut buf = Buffer::empty(area);
            render(area, &mut buf, &ctx, model);
            buffer_text(&buf)
        };
        assert!(show(&Model::initial()).contains("Loading..."));
        let (empty, _) = apply_items(Model::initial(), "main", Ok(vec![]));
        assert!(show(&empty).contains("Queue main is empty"));
        let (failed, _) = apply_items(Model::initial(), "main", Err("boom".into()));
        assert!(show(&failed).contains("Error: boom"));
    }

    #[test]
    fn j_and_k_navigate_and_enter_opens_the_ticket() {
        let (model, _) = press(loaded(), KeyCode::Char('j'));
        assert_eq!(model.queue.selected, 1);
        let (model, _) = press(model, KeyCode::Char('k'));
        let (model, _) = press(model, KeyCode::Char('k'));
        assert_eq!(model.queue.selected, 0);
        let (model, _) = press(model, KeyCode::Down);
        let (model, _) = press(model, KeyCode::Enter);
        assert_eq!(
            model.navigation_model.current_page(),
            &PageId::TicketDetail {
                ticket_id: "u-2".into()
            }
        );
    }

    #[test]
    fn shift_j_and_k_move_the_item_and_do_nothing_at_the_ends() {
        let (_, cmds) = press(loaded(), KeyCode::Char('J'));
        assert_eq!(
            ops(&cmds),
            [QueueOp::Move {
                queue: "main".into(),
                ticket: "u-1".into(),
                rank: Rank::After("u-2".into())
            }]
        );
        let (_, cmds) = press(loaded(), KeyCode::Char('K'));
        assert!(cmds.is_empty(), "first item cannot move up");
        let mut last = loaded();
        last.queue.selected = 2;
        let (_, cmds) = press(last.clone(), KeyCode::Char('J'));
        assert!(cmds.is_empty(), "last item cannot move down");
        let (_, cmds) = press(last, KeyCode::Char('K'));
        assert_eq!(
            ops(&cmds),
            [QueueOp::Move {
                queue: "main".into(),
                ticket: "u-3".into(),
                rank: Rank::Before("u-2".into())
            }]
        );
    }

    #[test]
    fn d_removes_the_selected_item() {
        let mut model = loaded();
        model.queue.selected = 1;
        let (_, cmds) = press(model, KeyCode::Char('d'));
        assert_eq!(
            ops(&cmds),
            [QueueOp::Remove {
                queue: "main".into(),
                ticket: "u-2".into()
            }]
        );
        let (_, cmds) = press(initial_on_queue(), KeyCode::Char('d'));
        assert!(cmds.is_empty(), "nothing to remove");
    }

    #[test]
    fn a_prompts_for_an_id_and_adds_it_at_the_end() {
        let (model, _) = press(loaded(), KeyCode::Char('a'));
        assert!(matches!(
            model.active_overlay,
            Some(ActiveOverlay::TextInput {
                purpose: InputPurpose::QueueAdd { .. },
                ..
            })
        ));
        let (model, _) = press(model, KeyCode::Char(' '));
        let (model, _) = press(model, KeyCode::Char('u'));
        let (model, _) = press(model, KeyCode::Char('-'));
        let (model, _) = press(model, KeyCode::Char('9'));
        let (model, cmds) = press(model, KeyCode::Enter);
        assert!(model.active_overlay.is_none());
        assert_eq!(
            ops(&cmds),
            [QueueOp::Add {
                queue: "main".into(),
                ticket: "u-9".into()
            }]
        );
        let (model, _) = press(loaded(), KeyCode::Char('a'));
        let (_, cmds) = press(model, KeyCode::Enter);
        assert!(cmds.is_empty(), "an empty ID is not sent");
    }

    #[test]
    fn brackets_cycle_the_queues_and_wrap() {
        let (model, cmds) = press(loaded(), KeyCode::Char(']'));
        assert_eq!(model.queue.current, "other");
        assert!(model.queue.items.is_empty());
        assert!(
            fetches(&cmds)
                .iter()
                .any(|f| matches!(f, FetchCmd::QueueItems { name } if name == "other"))
        );
        let (model, _) = press(model, KeyCode::Char(']'));
        assert_eq!(model.queue.current, "main", "wraps");
        let (model, _) = press(model, KeyCode::Char('['));
        assert_eq!(model.queue.current, "other");
        let mut single = loaded();
        single.queue.queues.truncate(1);
        let (_, cmds) = press(single, KeyCode::Char(']'));
        assert!(cmds.is_empty(), "one queue: nothing to cycle");
    }

    #[test]
    fn an_answer_for_another_queue_is_ignored() {
        let (model, _) = apply_items(loaded(), "other", Ok(vec![item("x-1", 1)]));
        assert_eq!(model.queue.items.len(), 3);
    }

    #[test]
    fn reload_keeps_the_selected_item_selected() {
        let mut model = loaded();
        model.queue.selected = 1;
        let moved = vec![item("u-2", 1), item("u-1", 2), item("u-3", 3)];
        let (model, _) = apply_items(model, "main", Ok(moved));
        assert_eq!(model.queue.selected, 0);
    }

    #[test]
    fn a_finished_change_refetches_and_an_error_shows() {
        let (model, cmds) = op_done(loaded(), Ok(()));
        assert!(model.banner.is_none());
        assert_eq!(fetches(&cmds).len(), 2);
        let (model, cmds) = op_done(model, Err("not_found: nope".into()));
        assert!(model.banner.is_some());
        assert_eq!(fetches(&cmds).len(), 2);
        let done = Msg::Data(Box::new(DataMsg::QueueOpDone(Ok(()))));
        assert_eq!(fetches(&update(loaded(), done).1).len(), 2);
    }

    #[test]
    fn queue_and_ticket_events_refetch_the_page() {
        use urukui::api::ChangeKind;
        for kind in [ChangeKind::Queue, ChangeKind::Ticket] {
            let (model, _) = update(
                loaded(),
                Msg::Changed {
                    kind,
                    ids: vec!["main".into()],
                },
            );
            let (_, cmds) = update(model, Msg::ChangesDue);
            let fetched = fetches(&cmds);
            assert!(
                fetched.iter().any(|f| matches!(f, FetchCmd::Queues)),
                "{kind:?}"
            );
            assert!(
                fetched
                    .iter()
                    .any(|f| matches!(f, FetchCmd::QueueItems { .. }))
            );
        }
    }

    #[test]
    fn the_queue_tab_sits_between_tickets_and_help_on_u() {
        let (model, cmds) = press(Model::initial(), KeyCode::Char('u'));
        assert_eq!(model.navigation_model.active_tab, TabId::Queue);
        assert!(fetches(&cmds).iter().any(|f| matches!(f, FetchCmd::Queues)));
        assert!(model.queue.data.is_loading());
    }
}
