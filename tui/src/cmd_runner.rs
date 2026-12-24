use std::time::Duration;

use futures_util::StreamExt;
use tokio::sync::mpsc;
use urukui::api::{
    AddActivity, ChangeKind, CreateTicket, TicketListItem, TicketStatus, UpdateFeature,
    UpdateSettings, UpdateTicket,
};
use urukui::client::{ClientError, EventBytes, UrukClient};
use urukui::sse::{SseParser, parse_change};

use super::cmd::{Cmd, FetchCmd};
use super::model::LiveStatus;
use super::msg::{
    DataMsg, Msg, PendingTicket, PlanOpMsg, PlanOpResult, PlanRollback, QueryPage, Rollback,
    TicketOpMsg, TicketOpResult,
};
use super::pages::queue_list::QueueOp;
use super::plan::PlanKind;
use super::state::StateStore;

/// Author recorded on activities added from the TUI.
pub const ACTIVITY_AUTHOR: &str = "tui";

/// First reconnect delay of the event stream; doubles per failure.
const BACKOFF_BASE: Duration = Duration::from_secs(1);
/// Longest reconnect delay of the event stream.
const BACKOFF_MAX: Duration = Duration::from_secs(30);
/// A connection that delivers nothing (no event, no `:` heartbeat; the
/// server sends one every 25 s) for this long is dropped and reconnected.
const STREAM_IDLE_TIMEOUT: Duration = Duration::from_secs(60);

/// Executes `Cmd` values produced by the update function and sends result
/// `Msg`s back through the event channel.
///
/// The command runner is the boundary between the pure TEA core and the
/// impure world of I/O and async operations: every server call happens in a
/// spawned task, so input never waits on the network.
#[derive(Clone)]
pub struct CmdRunner {
    msg_tx: mpsc::UnboundedSender<Msg>,
    client: UrukClient,
    /// Where `Cmd::SaveState` writes (`None`: no state is kept).
    state: Option<StateStore>,
}

impl CmdRunner {
    /// Create a new command runner that sends result messages through the given channel.
    pub fn new(
        msg_tx: mpsc::UnboundedSender<Msg>,
        client: UrukClient,
        state: Option<StateStore>,
    ) -> Self {
        Self {
            msg_tx,
            client,
            state,
        }
    }

    /// Execute a command. Some commands (like `Quit`) produce messages synchronously;
    /// others will spawn async tasks that send messages when complete.
    pub fn execute(&self, cmd: Cmd) {
        match cmd {
            Cmd::None => {}
            Cmd::Quit => {
                let _ = self.msg_tx.send(Msg::Quit);
            }
            Cmd::Batch(cmds) => {
                for cmd in cmds {
                    self.execute(cmd);
                }
            }
            Cmd::Fetch(fetch) => self.execute_fetch(fetch),
            Cmd::TicketOp { op, rollback } => self.execute_ticket_op(op, rollback),
            Cmd::PlanOp { op, rollback } => self.execute_plan_op(op, rollback),
            Cmd::QueueOp(op) => self.execute_queue_op(op),
            Cmd::SubscribeEvents => {
                let (client, tx) = (self.client.clone(), self.msg_tx.clone());
                tokio::spawn(run_event_stream(client, tx, STREAM_IDLE_TIMEOUT));
            }
            Cmd::After { delay, msg } => {
                let tx = self.msg_tx.clone();
                tokio::spawn(async move {
                    tokio::time::sleep(delay).await;
                    let _ = tx.send(*msg);
                });
            }
            Cmd::SaveTheme { theme, previous } => self.execute_save_theme(theme, previous),
            // Written in place, in order: the file is small and saves are rare.
            Cmd::SaveState(entry) => {
                if let Some(Err(message)) = self.state.as_ref().map(|s| s.save(&entry)) {
                    let variant = crate::components::banner::BannerVariant::Error;
                    let _ = self.msg_tx.send(Msg::BannerShow { message, variant });
                }
            }
            Cmd::SpawnEditor { .. } | Cmd::EditTicket { .. } => {
                // Handled by the TEA loop directly, not by CmdRunner.
            }
        }
    }

    /// Execute a list of commands.
    pub fn execute_all(&self, cmds: Vec<Cmd>) {
        for cmd in cmds {
            self.execute(cmd);
        }
    }

    /// Run a ticket operation in a task and send its result.
    fn execute_ticket_op(&self, op: TicketOpMsg, rollback: Option<Rollback>) {
        let tx = self.msg_tx.clone();
        let client = self.client.clone();
        tokio::spawn(async move {
            let result = run_ticket_op(&client, &op).await;
            let msg = TicketOpResult {
                op,
                result,
                rollback,
            };
            let _ = tx.send(Msg::TicketOpResult(Box::new(msg)));
        });
    }

    /// Run a feature or roadmap operation in a task and send its result.
    fn execute_plan_op(&self, op: PlanOpMsg, rollback: Option<PlanRollback>) {
        let tx = self.msg_tx.clone();
        let client = self.client.clone();
        tokio::spawn(async move {
            let result = run_plan_op(&client, &op).await;
            let msg = PlanOpResult { result, rollback };
            let _ = tx.send(Msg::PlanOpResult(Box::new(msg)));
        });
    }

    /// Run a queue change in a task and send how it went.
    fn execute_queue_op(&self, op: QueueOp) {
        let tx = self.msg_tx.clone();
        let client = self.client.clone();
        tokio::spawn(async move {
            let result = run_queue_op(&client, &op).await.map_err(text);
            let _ = tx.send(Msg::Data(Box::new(DataMsg::QueueOpDone(result))));
        });
    }

    fn execute_save_theme(&self, theme: Option<String>, previous: Option<String>) {
        let tx = self.msg_tx.clone();
        let client = self.client.clone();
        tokio::spawn(async move {
            let req = UpdateSettings {
                theme: Some(theme.clone()),
            };
            let result = client.update_settings(&req).await.map_err(text);
            let _ = tx.send(Msg::ThemeSaved {
                theme,
                previous,
                result,
            });
        });
    }

    /// Spawn an async task to execute a data-fetching command.
    fn execute_fetch(&self, fetch: FetchCmd) {
        let tx = self.msg_tx.clone();
        let client = self.client.clone();
        tokio::spawn(async move {
            let data = run_fetch(&client, fetch).await;
            let _ = tx.send(Msg::Data(Box::new(data)));
        });
    }
}

async fn run_fetch(client: &UrukClient, fetch: FetchCmd) -> DataMsg {
    match fetch {
        FetchCmd::Views => DataMsg::ViewsLoaded(client.list_views().await.map_err(text)),
        FetchCmd::QueryTickets {
            target,
            q,
            offset,
            limit,
        } => {
            let result = query_page(client, &q, offset, limit).await;
            DataMsg::TicketsQueried {
                target,
                q,
                offset,
                result,
            }
        }
        FetchCmd::TicketDetail { ticket_id } => {
            let result = client.get_ticket(&ticket_id).await;
            DataMsg::DetailLoaded(result.map(Box::new).map_err(text))
        }
        FetchCmd::Activities {
            ticket_id,
            author_filter,
        } => {
            let result = client.get_ticket(&ticket_id).await.map(|detail| {
                let mut activities = detail.activities;
                if let Some(author) = author_filter {
                    activities.retain(|a| a.author == author);
                }
                activities
            });
            DataMsg::ActivitiesLoaded {
                ticket_id,
                result: result.map_err(text),
            }
        }
        FetchCmd::TicketForEdit { ticket_id } => {
            let result = client.get_ticket(&ticket_id).await;
            DataMsg::EditLoaded(result.map(Box::new).map_err(text))
        }
        FetchCmd::Projects => {
            let result = client.list_projects().await.map(|projects| {
                projects
                    .into_iter()
                    .filter(|p| p.archived_at.is_none())
                    .map(|p| crate::model::ProjectChoice {
                        key: p.key,
                        name: p.name,
                    })
                    .collect()
            });
            DataMsg::ProjectsLoaded(result.map_err(text))
        }
        FetchCmd::Features { roadmap } => {
            let result = client.list_features(roadmap.as_deref()).await;
            DataMsg::FeaturesLoaded {
                roadmap,
                result: result.map_err(text),
            }
        }
        FetchCmd::Roadmaps { parent } => {
            let result = client.list_roadmaps(parent.as_deref()).await;
            DataMsg::RoadmapsLoaded {
                parent,
                result: result.map_err(text),
            }
        }
        FetchCmd::Roadmap { id } => {
            let result = client.get_roadmap(&id).await.map_err(text);
            DataMsg::RoadmapLoaded { id, result }
        }
        FetchCmd::Feature { id } => {
            let result = client.get_feature(&id).await.map_err(text);
            DataMsg::FeatureLoaded { id, result }
        }
        FetchCmd::Queues => DataMsg::QueuesLoaded(client.list_queues().await.map_err(text)),
        FetchCmd::QueueItems { name } => {
            let result = client.list_queue_items(&name).await.map_err(text);
            DataMsg::QueueItemsLoaded { name, result }
        }
        FetchCmd::Settings => DataMsg::SettingsLoaded(client.get_settings().await.map_err(text)),
    }
}

/// Forward one connection's change events until it fails, ends, or is
/// silent for `idle` (half-open).
async fn forward_events(mut stream: EventBytes, tx: &mpsc::UnboundedSender<Msg>, idle: Duration) {
    let mut parser = SseParser::new();
    while let Ok(Some(Ok(chunk))) = tokio::time::timeout(idle, stream.next()).await {
        for event in parser.feed(&chunk).iter().map(|d| parse_change(d)) {
            let _ = tx.send(Msg::Changed {
                kind: event.kind,
                ids: event.ids,
            });
        }
    }
}

/// The wait before reconnect attempt `attempt` (0-based): 1 s doubling to 30 s.
fn backoff(attempt: u32) -> Duration {
    BACKOFF_BASE
        .saturating_mul(2u32.saturating_pow(attempt))
        .min(BACKOFF_MAX)
}

/// Read `/api/events` into `tx` until the TUI exits. A failed, ended or
/// silent (`idle`) stream reconnects with backoff; a connect after a failure
/// sends a `Reset` change, since events may have been missed meanwhile.
async fn run_event_stream(client: UrukClient, tx: mpsc::UnboundedSender<Msg>, idle: Duration) {
    let mut attempt = 0;
    while !tx.is_closed() {
        if let Ok(Ok(stream)) = tokio::time::timeout(idle, client.events()).await {
            if attempt > 0 {
                let resync = Msg::Changed {
                    kind: ChangeKind::Reset,
                    ids: vec![],
                };
                let _ = tx.send(resync);
            }
            attempt = 0;
            let _ = tx.send(Msg::Live(LiveStatus::Open));
            forward_events(stream, &tx, idle).await;
        }
        if tx.send(Msg::Live(LiveStatus::Reconnecting)).is_err() {
            return;
        }
        tokio::time::sleep(backoff(attempt)).await;
        attempt += 1;
    }
}

/// Make one plan operation's call (its success is silent).
async fn run_plan_op(client: &UrukClient, op: &PlanOpMsg) -> Result<(), ClientError> {
    match op {
        PlanOpMsg::SetStatus { kind, id, status } => {
            let req = UpdateFeature {
                status: Some(*status),
                ..UpdateFeature::default()
            };
            match kind {
                PlanKind::Feature => client.update_feature(id, &req).await.map(drop),
                PlanKind::Roadmap => client.update_roadmap(id, &req).await.map(drop),
            }
        }
        PlanOpMsg::Rank { kind, id, rank } => match kind {
            PlanKind::Feature => client.rank_feature(id, rank).await.map(drop),
            PlanKind::Roadmap => client.rank_roadmap(id, rank).await.map(drop),
        },
    }
}

/// Make one queue change's call.
async fn run_queue_op(client: &UrukClient, op: &QueueOp) -> Result<(), ClientError> {
    let queue = op.queue();
    match op {
        QueueOp::Add { ticket, .. } => client.add_queue_item(queue, ticket).await,
        QueueOp::Remove { ticket, .. } => client.remove_queue_item(queue, ticket).await,
        QueueOp::Move { ticket, rank, .. } => client.rank_queue_item(queue, ticket, rank).await,
    }
    .map(drop)
}

fn text(e: ClientError) -> String {
    e.to_string()
}

/// `limit` rows of query `q` from `offset`, as table rows.
async fn query_page(
    client: &UrukClient,
    q: &str,
    offset: u32,
    limit: u32,
) -> Result<QueryPage, String> {
    let page = client.query_tickets(q, limit, offset).await.map_err(text)?;
    let rows = page
        .tickets
        .into_iter()
        .map(|ticket| TicketListItem {
            ticket,
            depth: None,
        })
        .collect();
    Ok((rows, page.total))
}

/// Make one ticket operation's call; `Ok` carries the success message to
/// show, `None` for operations whose success is silent.
async fn run_ticket_op(
    client: &UrukClient,
    op: &TicketOpMsg,
) -> Result<Option<String>, ClientError> {
    match op {
        TicketOpMsg::Close { ticket_id } => {
            let req = status_update(TicketStatus::Closed, None);
            client.update_ticket(ticket_id, &req).await?;
            Ok(Some(format!("{ticket_id} → closed")))
        }
        TicketOpMsg::ForceClose { ticket_id } => {
            let req = status_update(TicketStatus::Closed, Some(true));
            client.update_ticket(ticket_id, &req).await?;
            Ok(None)
        }
        TicketOpMsg::Open { ticket_id } => {
            let req = status_update(TicketStatus::Open, None);
            client.update_ticket(ticket_id, &req).await?;
            Ok(Some(format!("{ticket_id} → open")))
        }
        TicketOpMsg::Review { ticket_id } => {
            let req = status_update(TicketStatus::InReview, None);
            client.update_ticket(ticket_id, &req).await?;
            Ok(Some(format!("{ticket_id} → in review")))
        }
        TicketOpMsg::ToVerify { ticket_id } => {
            let req = status_update(TicketStatus::ToVerify, None);
            client.update_ticket(ticket_id, &req).await?;
            Ok(Some(format!("{ticket_id} → to verify")))
        }
        TicketOpMsg::SetPriority {
            ticket_id,
            priority,
        } => {
            let req = UpdateTicket {
                priority: Some(*priority),
                ..UpdateTicket::default()
            };
            client.update_ticket(ticket_id, &req).await?;
            Ok(None)
        }
        TicketOpMsg::SetType {
            ticket_id,
            ticket_type,
        } => {
            let req = UpdateTicket {
                ticket_type: Some(*ticket_type),
                ..UpdateTicket::default()
            };
            client.update_ticket(ticket_id, &req).await?;
            Ok(None)
        }
        TicketOpMsg::SetBranch { ticket_id, branch } => {
            let value = (!branch.is_empty()).then(|| branch.clone());
            let req = UpdateTicket {
                branch: Some(value),
                ..UpdateTicket::default()
            };
            client.update_ticket(ticket_id, &req).await?;
            if branch.is_empty() {
                Ok(Some(format!("Branch cleared for {ticket_id}")))
            } else {
                Ok(Some(format!("Branch set to {branch} for {ticket_id}")))
            }
        }
        TicketOpMsg::Create { pending } => {
            let created = client.create_ticket(&create_request(pending)).await?;
            Ok(Some(format!("Created {}", created.ticket.id)))
        }
        TicketOpMsg::UpdateFields {
            ticket_id, update, ..
        } => {
            let updated = client.update_ticket(ticket_id, update).await?;
            Ok(Some(format!("Updated {}", updated.ticket.id)))
        }
        TicketOpMsg::AddActivity { ticket_id, message } => {
            let req = AddActivity {
                author: ACTIVITY_AUTHOR.to_string(),
                message: message.clone(),
            };
            client.add_activity(ticket_id, &req).await?;
            Ok(Some(format!("Added activity to {ticket_id}")))
        }
        TicketOpMsg::Rank { ticket_id, rank } => {
            client.rank_ticket(ticket_id, rank).await?;
            Ok(None)
        }
    }
}

fn status_update(status: TicketStatus, force: Option<bool>) -> UpdateTicket {
    UpdateTicket {
        status: Some(status),
        force,
        ..UpdateTicket::default()
    }
}

/// The `POST /api/tickets` body for a pending ticket.
fn create_request(pending: &PendingTicket) -> CreateTicket {
    let body = (!pending.body.is_empty()).then(|| pending.body.clone());
    CreateTicket {
        project: pending.project.clone(),
        title: pending.title.clone(),
        ticket_type: Some(pending.ticket_type),
        priority: Some(pending.priority),
        body,
        parent: pending.parent.clone(),
        feature: pending.feature.clone(),
        branch: pending.branch.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use urukui::api::TicketType;

    fn make_runner() -> (CmdRunner, mpsc::UnboundedReceiver<Msg>) {
        let (tx, rx) = mpsc::unbounded_channel();
        let target = urukui::remote::Target::Socket("/nonexistent/uruk.sock".into());
        let client = UrukClient::new(&target).unwrap();
        (CmdRunner::new(tx, client, None), rx)
    }

    #[tokio::test]
    async fn quit_cmd_sends_quit_msg() {
        let (runner, mut rx) = make_runner();
        runner.execute(Cmd::Quit);
        assert!(matches!(rx.recv().await.unwrap(), Msg::Quit));
    }

    #[tokio::test]
    async fn save_state_writes_the_file_and_shows_failures() {
        let tmp = tempfile::tempdir().unwrap();
        let (tx, mut rx) = mpsc::unbounded_channel();
        let target = urukui::remote::Target::Socket("/nonexistent/uruk.sock".into());
        let client = UrukClient::new(&target).unwrap();
        let store = StateStore {
            path: tmp.path().join("urukui-state.json"),
            dir: "/a".into(),
        };
        let runner = CmdRunner::new(tx, client, Some(store.clone()));
        let entry = crate::state::DirState {
            project: None,
            view: None,
            query: "is:open".into(),
        };
        runner.execute(Cmd::SaveState(entry.clone()));
        assert_eq!(store.load(), Ok(Some(entry.clone())));
        // A directory where the file should be: the write fails.
        std::fs::remove_file(&store.path).unwrap();
        std::fs::create_dir(&store.path).unwrap();
        runner.execute(Cmd::SaveState(entry));
        match rx.recv().await.unwrap() {
            Msg::BannerShow { message, .. } => {
                assert!(message.starts_with("state file "), "{message}")
            }
            other => panic!("expected a banner, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn none_cmd_sends_nothing() {
        let (runner, mut rx) = make_runner();
        runner.execute(Cmd::None);
        drop(runner);
        assert!(rx.recv().await.is_none());
    }

    #[tokio::test]
    async fn batch_cmd_executes_all() {
        let (runner, mut rx) = make_runner();
        runner.execute(Cmd::Batch(vec![Cmd::Quit, Cmd::Quit]));
        drop(runner);
        assert!(matches!(rx.recv().await.unwrap(), Msg::Quit));
        assert!(matches!(rx.recv().await.unwrap(), Msg::Quit));
    }

    #[tokio::test]
    async fn query_tickets_sends_error_when_server_unavailable() {
        let (runner, mut rx) = make_runner();
        runner.execute(Cmd::Fetch(FetchCmd::QueryTickets {
            target: crate::msg::QueryTarget::List,
            q: String::new(),
            offset: 0,
            limit: 100,
        }));
        match rx.recv().await.unwrap() {
            Msg::Data(data) => match *data {
                DataMsg::TicketsQueried { result: Err(e), .. } => {
                    assert!(e.starts_with("uruk-server not running at"), "{e}");
                }
                other => panic!("expected query error, got {other:?}"),
            },
            other => panic!("expected Data msg, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn fetch_detail_sends_error_when_server_unavailable() {
        let (runner, mut rx) = make_runner();
        runner.execute(Cmd::Fetch(FetchCmd::TicketDetail {
            ticket_id: "ur-test".to_string(),
        }));
        match rx.recv().await.unwrap() {
            Msg::Data(data) => assert!(matches!(*data, DataMsg::DetailLoaded(ref r) if r.is_err())),
            other => panic!("expected Data msg, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn ticket_op_error_carries_the_rollback() {
        let (runner, mut rx) = make_runner();
        let rollback = Rollback::Swap {
            a: "x-1".into(),
            b: "x-2".into(),
        };
        runner.execute(Cmd::TicketOp {
            op: TicketOpMsg::Close {
                ticket_id: "x-1".into(),
            },
            rollback: Some(rollback.clone()),
        });
        match rx.recv().await.unwrap() {
            Msg::TicketOpResult(r) => {
                assert!(matches!(r.result, Err(ClientError::Unreachable(_))));
                assert_eq!(r.rollback, Some(rollback));
            }
            other => panic!("expected op result, got {other:?}"),
        }
    }

    #[test]
    fn backoff_doubles_from_one_second_to_thirty() {
        let secs: Vec<u64> = (0..7).map(|a| backoff(a).as_secs()).collect();
        assert_eq!(secs, vec![1, 2, 4, 8, 16, 30, 30]);
        assert_eq!(backoff(u32::MAX), BACKOFF_MAX);
    }

    #[tokio::test]
    async fn event_stream_reports_reconnecting_when_server_unavailable() {
        let (runner, mut rx) = make_runner();
        runner.execute(Cmd::SubscribeEvents);
        assert!(matches!(
            rx.recv().await.unwrap(),
            Msg::Live(LiveStatus::Reconnecting)
        ));
    }

    #[tokio::test]
    async fn after_sends_its_msg_later() {
        let (runner, mut rx) = make_runner();
        runner.execute(Cmd::After {
            delay: Duration::from_millis(1),
            msg: Box::new(Msg::ChangesDue),
        });
        assert!(matches!(rx.recv().await.unwrap(), Msg::ChangesDue));
    }

    /// A stream of `chunks`, each after `gap`, then silent forever.
    fn chunks_then_silence(chunks: Vec<&'static [u8]>, gap: Duration) -> EventBytes {
        let sent = futures_util::stream::iter(chunks).then(move |c| async move {
            tokio::time::sleep(gap).await;
            Ok(c.to_vec())
        });
        Box::pin(sent.chain(futures_util::stream::pending()))
    }

    #[tokio::test]
    async fn a_silent_stream_is_dropped_after_the_idle_timeout() {
        let (tx, mut rx) = mpsc::unbounded_channel();
        let stream = chunks_then_silence(vec![b":\n\n"], Duration::ZERO);
        let idle = Duration::from_millis(20);
        let done = tokio::time::timeout(Duration::from_secs(2), forward_events(stream, &tx, idle));
        assert!(done.await.is_ok(), "a silent stream must be dropped");
        drop(tx);
        assert!(rx.recv().await.is_none());
    }

    #[tokio::test]
    async fn heartbeats_and_events_keep_the_stream_open() {
        let (tx, mut rx) = mpsc::unbounded_channel();
        let event: &'static [u8] = b"data: {\"kind\":\"ticket\",\"ids\":[\"x-1\"]}\n\n";
        let chunks = vec![b":\n\n" as &[u8], event, b":\n\n", event, b":\n\n", event];
        // 6 chunks 15 ms apart: 90 ms in all, with a 40 ms idle limit.
        let stream = chunks_then_silence(chunks, Duration::from_millis(15));
        let forwarding = forward_events(stream, &tx, Duration::from_millis(40));
        let done = tokio::time::timeout(Duration::from_secs(2), forwarding).await;
        assert!(done.is_ok(), "the stream must be dropped once silent");
        drop(tx);
        let mut changes = 0;
        while let Some(msg) = rx.recv().await {
            assert!(matches!(
                msg,
                Msg::Changed {
                    kind: ChangeKind::Ticket,
                    ..
                }
            ));
            changes += 1;
        }
        assert_eq!(changes, 3);
    }

    /// Answers each connect with the stream's headers and one heartbeat,
    /// then holds the connection open and says nothing (half-open).
    fn serve_silently(listener: std::os::unix::net::UnixListener) {
        use std::io::{Read, Write};
        let head = "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\n\
                    transfer-encoding: chunked\r\n\r\n3\r\n:\n\n\r\n";
        let mut held = vec![];
        for mut conn in listener.incoming().map(Result::unwrap) {
            let mut request = [0u8; 4096];
            let _ = conn.read(&mut request).unwrap();
            conn.write_all(head.as_bytes()).unwrap();
            held.push(conn);
        }
    }

    fn live_label(msg: &Msg) -> &'static str {
        match msg {
            Msg::Live(LiveStatus::Open) => "open",
            Msg::Live(LiveStatus::Reconnecting) => "reconnecting",
            Msg::Changed {
                kind: ChangeKind::Reset,
                ..
            } => "reset",
            _ => "other",
        }
    }

    /// The labels of the next `n` messages.
    async fn read_labels(rx: &mut mpsc::UnboundedReceiver<Msg>, n: usize) -> Vec<&'static str> {
        let mut seen = vec![];
        while seen.len() < n {
            let Some(msg) = rx.recv().await else { break };
            seen.push(live_label(&msg));
        }
        seen
    }

    #[tokio::test]
    async fn a_silent_server_goes_through_reconnect_and_resync() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("server.sock");
        let listener = std::os::unix::net::UnixListener::bind(&path).unwrap();
        std::thread::spawn(move || serve_silently(listener));
        let client = UrukClient::new(&urukui::remote::Target::Socket(path)).unwrap();
        let (tx, mut rx) = mpsc::unbounded_channel();
        let task = tokio::spawn(run_event_stream(client, tx, Duration::from_millis(100)));
        let wanted = ["open", "reconnecting", "reset", "open"];
        let reading = read_labels(&mut rx, wanted.len());
        let seen = tokio::time::timeout(Duration::from_secs(5), reading).await;
        task.abort();
        assert_eq!(seen, Ok(wanted.to_vec()));
    }

    #[test]
    fn create_request_maps_pending_fields() {
        let pending = PendingTicket {
            project: "uruk".into(),
            title: "T".into(),
            ticket_type: TicketType::Design,
            priority: 1,
            body: String::new(),
            parent: Some("uruk-1".into()),
            feature: Some("F-2".into()),
            branch: None,
        };
        let json = serde_json::to_value(create_request(&pending)).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "project": "uruk", "title": "T", "type": "design", "priority": 1,
                "parent": "uruk-1", "feature": "F-2"
            })
        );
    }
}
