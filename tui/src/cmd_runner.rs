use tokio::sync::mpsc;
use tracing::{debug, error, info, trace, warn};

use super::cmd::{Cmd, FetchCmd};
use super::msg::{DataMsg, Msg, TicketOpMsg, TicketOpResultMsg, UiEventItem};

/// Executes `Cmd` values produced by the update function and sends result
/// `Msg`s back through the event channel.
///
/// The command runner is the boundary between the pure TEA core and the
/// impure world of I/O and async operations. It holds a gRPC server port
/// and optional project filter for scoping data fetches.
#[derive(Clone)]
pub struct CmdRunner {
    msg_tx: mpsc::UnboundedSender<Msg>,
    port: u16,
    project_filter: Option<String>,
    config_dir: std::path::PathBuf,
}

impl CmdRunner {
    /// Create a new command runner that sends result messages through the given channel.
    pub fn new(
        msg_tx: mpsc::UnboundedSender<Msg>,
        port: u16,
        project_filter: Option<String>,
        config_dir: std::path::PathBuf,
    ) -> Self {
        Self {
            msg_tx,
            port,
            project_filter,
            config_dir,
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
            Cmd::SubscribeUiEvents => self.subscribe_ui_events(),
            Cmd::TicketOp(op) => self.execute_ticket_op(op),
            Cmd::PersistTheme { theme_name } => self.persist_theme(theme_name),
            Cmd::SpawnEditor { .. } => {
                // Handled by the TEA loop directly, not by CmdRunner.
            }
            Cmd::EditTicket { .. } => {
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

    /// Persist the selected theme name to ur.toml in a background thread.
    /// Uses the project_filter to decide per-project vs global save.
    fn persist_theme(&self, theme_name: String) {
        let config_dir = self.config_dir.clone();
        let project = self.project_filter.clone();
        tokio::task::spawn_blocking(move || {
            let result = if let Some(ref key) = project {
                ur_config::save_project_theme_name(&config_dir, key, &theme_name)
            } else {
                ur_config::save_theme_name(&config_dir, &theme_name)
            };
            if let Err(e) = result {
                warn!("failed to persist theme to ur.toml: {e}");
            }
        });
    }

    /// Spawn a long-lived background task that subscribes to the server's UI
    /// event stream and forwards batches as `Msg::UiEvent`. Reconnects with
    /// backoff if the stream drops (e.g., server restart) so the TUI keeps
    /// receiving push updates without requiring a manual restart.
    fn subscribe_ui_events(&self) {
        let tx = self.msg_tx.clone();
        let port = self.port;
        tokio::spawn(ui_event_subscription_loop(port, tx));
    }

    /// Route a ticket operation to the appropriate handler method.
    fn execute_ticket_op(&self, op: TicketOpMsg) {
        match op {
            TicketOpMsg::Close { ticket_id } => self.exec_close(ticket_id),
            TicketOpMsg::ForceClose { ticket_id } => self.exec_force_close(ticket_id),
            TicketOpMsg::SetPriority {
                ticket_id,
                priority,
            } => self.exec_set_priority(ticket_id, priority),
            TicketOpMsg::SetType {
                ticket_id,
                ticket_type,
            } => self.exec_set_type(ticket_id, ticket_type),
            TicketOpMsg::SetBranch { ticket_id, branch } => {
                self.exec_set_branch(ticket_id, branch);
            }
            TicketOpMsg::Create { pending } => self.exec_create(pending),
            TicketOpMsg::Open { ticket_id } => self.exec_open(ticket_id),
            TicketOpMsg::UpdateFields {
                ticket_id,
                project,
                title,
                ticket_type,
                priority,
                body,
                branch,
                meta_set,
                meta_delete,
            } => self.exec_update_fields(
                ticket_id,
                project,
                title,
                ticket_type,
                priority,
                body,
                branch,
                meta_set,
                meta_delete,
            ),
        }
    }

    fn exec_close(&self, ticket_id: String) {
        let tx = self.msg_tx.clone();
        let port = self.port;
        tokio::spawn(async move {
            debug!(port, %ticket_id, "v2: closing ticket");
            let result = update_ticket_status(port, &ticket_id, "closed", false).await;
            let msg = TicketOpResultMsg::Closed {
                result: result.map(|()| format!("{ticket_id} → closed")),
            };
            let _ = tx.send(Msg::TicketOpResult(msg));
        });
    }

    fn exec_open(&self, ticket_id: String) {
        let tx = self.msg_tx.clone();
        let port = self.port;
        tokio::spawn(async move {
            debug!(port, %ticket_id, "v2: reopening ticket");
            let result = update_ticket_status(port, &ticket_id, "open", false).await;
            let msg = TicketOpResultMsg::Opened {
                result: result.map(|()| format!("{ticket_id} → open")),
            };
            let _ = tx.send(Msg::TicketOpResult(msg));
        });
    }

    fn exec_force_close(&self, ticket_id: String) {
        let tx = self.msg_tx.clone();
        let port = self.port;
        tokio::spawn(async move {
            debug!(port, %ticket_id, "v2: force-closing ticket");
            let result = update_ticket_status(port, &ticket_id, "closed", true).await;
            let msg = TicketOpResultMsg::ForceClosed {
                result: result.map(|()| format!("{ticket_id} → closed (force)")),
            };
            let _ = tx.send(Msg::TicketOpResult(msg));
        });
    }

    fn exec_set_priority(&self, ticket_id: String, priority: i64) {
        let tx = self.msg_tx.clone();
        let port = self.port;
        tokio::spawn(async move {
            debug!(port, %ticket_id, priority, "v2: setting ticket priority");
            let result = update_ticket_priority(port, &ticket_id, priority).await;
            let msg = TicketOpResultMsg::PrioritySet {
                result: result.map(|()| format!("Priority set to P{priority} for {ticket_id}")),
            };
            let _ = tx.send(Msg::TicketOpResult(msg));
        });
    }

    fn exec_set_type(&self, ticket_id: String, ticket_type: String) {
        let tx = self.msg_tx.clone();
        let port = self.port;
        tokio::spawn(async move {
            debug!(port, %ticket_id, %ticket_type, "v2: setting ticket type");
            let result = update_ticket_type(port, &ticket_id, &ticket_type).await;
            let msg = TicketOpResultMsg::TypeSet {
                result: result.map(|()| format!("Type set to {ticket_type} for {ticket_id}")),
            };
            let _ = tx.send(Msg::TicketOpResult(msg));
        });
    }

    fn exec_set_branch(&self, ticket_id: String, branch: String) {
        let tx = self.msg_tx.clone();
        let port = self.port;
        tokio::spawn(async move {
            debug!(port, %ticket_id, %branch, "v2: setting ticket branch");
            let result = update_ticket_branch(port, &ticket_id, &branch).await;
            let status_text = if branch.is_empty() {
                format!("Branch cleared for {ticket_id}")
            } else {
                format!("Branch set to {branch} for {ticket_id}")
            };
            let msg = TicketOpResultMsg::BranchSet {
                result: result.map(|()| status_text),
            };
            let _ = tx.send(Msg::TicketOpResult(msg));
        });
    }

    fn exec_create(&self, pending: super::msg::PendingTicket) {
        let tx = self.msg_tx.clone();
        let port = self.port;
        tokio::spawn(async move {
            debug!(port, project = %pending.project, "v2: creating ticket");
            let create_result = create_ticket(port, &pending).await;
            let (result, preserved) = match create_result {
                Err(e) => (Err(e), Some(pending)),
                Ok(ticket_id) => {
                    let meta_result = set_pending_meta(port, &ticket_id, &pending.meta).await;
                    match meta_result {
                        Ok(()) => (Ok(format!("Created {ticket_id}")), None),
                        Err(e) => (Err(format!("{ticket_id}: {e}")), None),
                    }
                }
            };
            let msg = TicketOpResultMsg::Created {
                result,
                pending: preserved,
            };
            let _ = tx.send(Msg::TicketOpResult(msg));
        });
    }

    #[allow(clippy::too_many_arguments)]
    fn exec_update_fields(
        &self,
        ticket_id: String,
        project: String,
        title: String,
        ticket_type: String,
        priority: i64,
        body: String,
        branch: Option<String>,
        meta_set: Vec<(String, String)>,
        meta_delete: Vec<String>,
    ) {
        let tx = self.msg_tx.clone();
        let port = self.port;
        tokio::spawn(async move {
            debug!(port, %ticket_id, "v2: updating ticket fields");
            let result = update_ticket_fields(
                port,
                &ticket_id,
                &project,
                &title,
                &ticket_type,
                priority,
                &body,
                branch,
            )
            .await;
            let result = match result {
                Err(e) => Err(e),
                Ok(final_id) => {
                    match apply_meta_diff(port, &final_id, &meta_set, &meta_delete).await {
                        Ok(()) => Ok(final_id),
                        Err(e) => Err(e),
                    }
                }
            };
            let msg = TicketOpResultMsg::Updated {
                result: result.map(|final_id| format!("Updated {final_id}")),
            };
            let _ = tx.send(Msg::TicketOpResult(msg));
        });
    }

    /// Spawn an async task to execute a data-fetching command via gRPC.
    fn execute_fetch(&self, fetch: FetchCmd) {
        let tx = self.msg_tx.clone();
        let port = self.port;
        let project_filter = self.project_filter.clone();

        match fetch {
            FetchCmd::Tickets {
                page_size,
                offset,
                include_children,
                statuses,
            } => {
                tokio::spawn(async move {
                    let result = fetch_tickets(
                        port,
                        project_filter,
                        page_size,
                        offset,
                        include_children,
                        statuses,
                    )
                    .await;
                    let _ = tx.send(Msg::Data(Box::new(DataMsg::TicketsLoaded(result))));
                });
            }
            FetchCmd::TicketDetail {
                ticket_id,
                child_page_size,
                child_offset,
                child_status_filter,
            } => {
                tokio::spawn(async move {
                    let result = fetch_ticket_detail(
                        port,
                        &ticket_id,
                        child_page_size,
                        child_offset,
                        child_status_filter,
                    )
                    .await;
                    let _ = tx.send(Msg::Data(Box::new(DataMsg::DetailLoaded(Box::new(result)))));
                });
            }
            FetchCmd::Activities {
                ticket_id,
                author_filter,
            } => {
                let tid = ticket_id.clone();
                tokio::spawn(async move {
                    let result = fetch_activities(port, &tid, author_filter).await;
                    let _ = tx.send(Msg::Data(Box::new(DataMsg::ActivitiesLoaded {
                        ticket_id,
                        result,
                    })));
                });
            }
        }
    }
}

/// Fetch tickets via `ListTickets` gRPC. Reuses the same RPC logic as v1's
/// `DataManager::fetch_tickets`.
async fn fetch_tickets(
    port: u16,
    project: Option<String>,
    page_size: Option<i32>,
    offset: Option<i32>,
    include_children: Option<bool>,
    statuses: Vec<String>,
) -> Result<(Vec<ur_rpc::proto::ticket::Ticket>, i32), String> {
    use ur_rpc::connection::connect;
    use ur_rpc::proto::ticket::ListTicketsRequest;
    use ur_rpc::proto::ticket::ticket_service_client::TicketServiceClient;

    debug!(port, "v2: fetching tickets");
    let status = if statuses.is_empty() {
        None
    } else {
        Some(statuses.join(","))
    };
    let channel = connect(port).await.map_err(|e| e.to_string())?;
    let mut client = TicketServiceClient::new(channel);
    let resp = client
        .list_tickets(ListTicketsRequest {
            project,
            ticket_type: None,
            status,
            meta_key: None,
            meta_value: None,
            tree_root_id: None,
            page_size,
            offset,
            include_children,
            parent_id: None,
        })
        .await
        .map_err(|e| {
            error!(port, error = %e, "v2: ticket fetch failed");
            e.to_string()
        })?;
    let inner = resp.into_inner();
    Ok((inner.tickets, inner.total_count))
}

/// Fetch full ticket detail (ticket + children) via concurrent `GetTicket`
/// and `ListTickets` RPCs.
async fn fetch_ticket_detail(
    port: u16,
    ticket_id: &str,
    child_page_size: Option<i32>,
    child_offset: Option<i32>,
    child_status_filter: Option<String>,
) -> Result<
    (
        ur_rpc::proto::ticket::GetTicketResponse,
        Vec<ur_rpc::proto::ticket::Ticket>,
        i32,
    ),
    String,
> {
    use ur_rpc::connection::connect;
    use ur_rpc::proto::ticket::ticket_service_client::TicketServiceClient;
    use ur_rpc::proto::ticket::{GetTicketRequest, ListTicketsRequest};

    debug!(port, %ticket_id, "v2: fetching ticket detail");
    let tid_get = ticket_id.to_owned();
    let tid_children = ticket_id.to_owned();

    let get_fut = async move {
        let channel = connect(port).await?;
        let mut client = TicketServiceClient::new(channel);
        let resp = client
            .get_ticket(GetTicketRequest {
                id: tid_get,
                activity_author_filter: None,
            })
            .await?;
        anyhow::Ok(resp.into_inner())
    };

    let list_fut = async move {
        let channel = connect(port).await?;
        let mut client = TicketServiceClient::new(channel);
        let resp = client
            .list_tickets(ListTicketsRequest {
                project: None,
                ticket_type: None,
                status: child_status_filter,
                meta_key: None,
                meta_value: None,
                tree_root_id: None,
                page_size: child_page_size,
                offset: child_offset,
                include_children: None,
                parent_id: Some(tid_children),
            })
            .await?;
        let inner = resp.into_inner();
        anyhow::Ok((inner.tickets, inner.total_count))
    };

    let (detail, (children, total)) = tokio::try_join!(get_fut, list_fut).map_err(|e| {
        error!(port, %ticket_id, error = %e, "v2: ticket detail fetch failed");
        e.to_string()
    })?;
    Ok((detail, children, total))
}

/// Fetch activities for a specific ticket via `GetTicket` with optional
/// author filter.
async fn fetch_activities(
    port: u16,
    ticket_id: &str,
    author_filter: Option<String>,
) -> Result<Vec<ur_rpc::proto::ticket::ActivityEntry>, String> {
    use ur_rpc::connection::connect;
    use ur_rpc::proto::ticket::GetTicketRequest;
    use ur_rpc::proto::ticket::ticket_service_client::TicketServiceClient;

    debug!(port, %ticket_id, "v2: fetching activities");
    let channel = connect(port).await.map_err(|e| e.to_string())?;
    let mut client = TicketServiceClient::new(channel);
    let resp = client
        .get_ticket(GetTicketRequest {
            id: ticket_id.to_owned(),
            activity_author_filter: author_filter,
        })
        .await
        .map_err(|e| {
            error!(port, %ticket_id, error = %e, "v2: activities fetch failed");
            e.to_string()
        })?;
    Ok(resp.into_inner().activities)
}

/// Reconnect loop around `consume_ui_event_stream`. Exits when the message
/// channel closes (TUI shutdown). Backoff doubles on consecutive errors,
/// capped at 10s, and resets after a clean stream close.
async fn ui_event_subscription_loop(port: u16, tx: mpsc::UnboundedSender<Msg>) {
    let initial = std::time::Duration::from_millis(500);
    let max_backoff = std::time::Duration::from_secs(10);
    let mut backoff = initial;
    loop {
        debug!(port, "v2: subscribing to UI event stream");
        let result = consume_ui_event_stream(port, &tx).await;
        if result.is_ok() {
            warn!(port, "v2: UI event stream closed by server, reconnecting");
            backoff = initial;
        } else if let Err(e) = result {
            warn!(port, error = %e, "v2: UI event stream disconnected, reconnecting");
        }
        if tx.is_closed() {
            return;
        }
        tokio::time::sleep(backoff).await;
        backoff = (backoff * 2).min(max_backoff);
    }
}

/// Connect to the UI event stream and forward batches as `Msg::UiEvent`.
///
/// Reuses the same gRPC `SubscribeUiEvents` RPC as v1. Each batch of events
/// is converted to `UiEventItem` values and sent through the message channel.
async fn consume_ui_event_stream(port: u16, tx: &mpsc::UnboundedSender<Msg>) -> Result<(), String> {
    use ur_rpc::connection::connect;
    use ur_rpc::proto::ticket::SubscribeUiEventsRequest;
    use ur_rpc::proto::ticket::ticket_service_client::TicketServiceClient;

    let channel = connect(port).await.map_err(|e| e.to_string())?;
    let mut client = TicketServiceClient::new(channel);
    let response = client
        .subscribe_ui_events(SubscribeUiEventsRequest {})
        .await
        .map_err(|e| e.to_string())?;
    let mut stream = response.into_inner();
    info!(port, "v2: UI event stream connected successfully");

    while let Some(batch) = stream.message().await.map_err(|e| e.to_string())? {
        let items: Vec<UiEventItem> = batch
            .events
            .into_iter()
            .map(|ev| UiEventItem {
                entity_type: ui_event_type_to_str(ev.entity_type()),
                entity_id: ev.entity_id,
            })
            .collect();
        trace!(batch_size = items.len(), "v2: received UI event batch");
        if !items.is_empty() && tx.send(Msg::UiEvent(items)).is_err() {
            break;
        }
    }
    Ok(())
}

/// Convert a proto UiEventType enum value to a string label.
fn ui_event_type_to_str(t: ur_rpc::proto::ticket::UiEventType) -> String {
    use ur_rpc::proto::ticket::UiEventType;
    match t {
        UiEventType::Ticket => "ticket".to_owned(),
        _ => "unknown".to_owned(),
    }
}

/// Update a ticket's status, optionally forcing recursive close of children.
async fn update_ticket_status(
    port: u16,
    ticket_id: &str,
    status: &str,
    force: bool,
) -> Result<(), String> {
    use ur_rpc::connection::connect;
    use ur_rpc::proto::ticket::UpdateTicketRequest;
    use ur_rpc::proto::ticket::ticket_service_client::TicketServiceClient;

    let channel = connect(port).await.map_err(|e| e.to_string())?;
    let mut client = TicketServiceClient::new(channel);
    client
        .update_ticket(UpdateTicketRequest {
            id: ticket_id.to_owned(),
            priority: None,
            status: Some(status.to_owned()),
            title: None,
            body: None,
            force,
            ticket_type: None,
            parent_id: None,
            branch: None,
            project: None,
        })
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Update a ticket's priority.
async fn update_ticket_priority(port: u16, ticket_id: &str, priority: i64) -> Result<(), String> {
    use ur_rpc::connection::connect;
    use ur_rpc::proto::ticket::UpdateTicketRequest;
    use ur_rpc::proto::ticket::ticket_service_client::TicketServiceClient;

    let channel = connect(port).await.map_err(|e| e.to_string())?;
    let mut client = TicketServiceClient::new(channel);
    client
        .update_ticket(UpdateTicketRequest {
            id: ticket_id.to_owned(),
            priority: Some(priority),
            status: None,
            title: None,
            body: None,
            force: false,
            ticket_type: None,
            parent_id: None,
            branch: None,
            project: None,
        })
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Update a ticket's type.
async fn update_ticket_type(port: u16, ticket_id: &str, ticket_type: &str) -> Result<(), String> {
    use ur_rpc::connection::connect;
    use ur_rpc::proto::ticket::UpdateTicketRequest;
    use ur_rpc::proto::ticket::ticket_service_client::TicketServiceClient;

    let channel = connect(port).await.map_err(|e| e.to_string())?;
    let mut client = TicketServiceClient::new(channel);
    client
        .update_ticket(UpdateTicketRequest {
            id: ticket_id.to_owned(),
            priority: None,
            status: None,
            title: None,
            body: None,
            force: false,
            ticket_type: Some(ticket_type.to_owned()),
            parent_id: None,
            branch: None,
            project: None,
        })
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Update a ticket's branch. Empty string clears the branch via the "NONE" sentinel.
async fn update_ticket_branch(port: u16, ticket_id: &str, branch: &str) -> Result<(), String> {
    use ur_rpc::connection::connect;
    use ur_rpc::proto::ticket::UpdateTicketRequest;
    use ur_rpc::proto::ticket::ticket_service_client::TicketServiceClient;

    let channel = connect(port).await.map_err(|e| e.to_string())?;
    let mut client = TicketServiceClient::new(channel);
    let branch_value = if branch.is_empty() {
        "NONE".to_owned()
    } else {
        branch.to_owned()
    };
    client
        .update_ticket(UpdateTicketRequest {
            id: ticket_id.to_owned(),
            priority: None,
            status: None,
            title: None,
            body: None,
            force: false,
            ticket_type: None,
            parent_id: None,
            branch: Some(branch_value),
            project: None,
        })
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Update a ticket's editable fields (project, title, type, priority, body).
#[allow(clippy::too_many_arguments)]
async fn update_ticket_fields(
    port: u16,
    ticket_id: &str,
    project: &str,
    title: &str,
    ticket_type: &str,
    priority: i64,
    body: &str,
    branch: Option<String>,
) -> Result<String, String> {
    use ur_rpc::connection::connect;
    use ur_rpc::proto::ticket::UpdateTicketRequest;
    use ur_rpc::proto::ticket::ticket_service_client::TicketServiceClient;

    let channel = connect(port).await.map_err(|e| e.to_string())?;
    let mut client = TicketServiceClient::new(channel);
    let resp = client
        .update_ticket(UpdateTicketRequest {
            id: ticket_id.to_owned(),
            priority: Some(priority),
            status: None,
            title: Some(title.to_owned()),
            body: Some(body.to_owned()),
            force: false,
            ticket_type: Some(ticket_type.to_owned()),
            parent_id: None,
            branch,
            project: Some(project.to_owned()),
        })
        .await
        .map_err(|e| e.to_string())?;
    let new_id = resp.into_inner().new_id;
    if new_id.is_empty() {
        Ok(ticket_id.to_owned())
    } else {
        Ok(new_id)
    }
}

/// Create a ticket, returning the new ticket ID.
async fn create_ticket(port: u16, pending: &super::msg::PendingTicket) -> Result<String, String> {
    use ur_rpc::connection::connect;
    use ur_rpc::proto::ticket::CreateTicketRequest;
    use ur_rpc::proto::ticket::ticket_service_client::TicketServiceClient;

    let channel = connect(port).await.map_err(|e| e.to_string())?;
    let mut client = TicketServiceClient::new(channel);
    let resp = client
        .create_ticket(CreateTicketRequest {
            project: pending.project.clone(),
            ticket_type: pending.ticket_type.clone(),
            status: String::new(),
            priority: pending.priority,
            parent_id: pending.parent_id.clone(),
            title: pending.title.clone(),
            body: pending.body.clone(),
            id: None,
            created_at: None,
            wip: false,
            branch: pending.branch.clone(),
        })
        .await
        .map_err(|e| e.to_string())?;
    Ok(resp.into_inner().id)
}

/// Set all non-empty metadata entries from a pending ticket creation on the
/// newly-created ticket. Skips entries whose value is empty or whitespace-only.
/// Returns `Err` on the first `set_ticket_meta` failure, with a message that
/// callers can prefix with the ticket ID to surface context.
async fn set_pending_meta(
    port: u16,
    ticket_id: &str,
    meta: &std::collections::BTreeMap<String, String>,
) -> Result<(), String> {
    for (key, value) in meta {
        if value.trim().is_empty() {
            continue;
        }
        set_ticket_meta(port, ticket_id, key, value).await?;
    }
    Ok(())
}

/// Set a metadata key-value pair on a ticket via `SetMeta` gRPC.
async fn set_ticket_meta(port: u16, ticket_id: &str, key: &str, value: &str) -> Result<(), String> {
    use ur_rpc::connection::connect;
    use ur_rpc::proto::ticket::SetMetaRequest;
    use ur_rpc::proto::ticket::ticket_service_client::TicketServiceClient;

    let channel = connect(port).await.map_err(|e| e.to_string())?;
    let mut client = TicketServiceClient::new(channel);
    client
        .set_meta(SetMetaRequest {
            ticket_id: ticket_id.to_owned(),
            key: key.to_owned(),
            value: value.to_owned(),
        })
        .await
        .map_err(|e| {
            error!(port, %ticket_id, %key, error = %e, "v2: set_ticket_meta failed");
            e.to_string()
        })?;
    Ok(())
}

/// Delete a metadata key from a ticket via `DeleteMeta` gRPC.
async fn delete_ticket_meta(port: u16, ticket_id: &str, key: &str) -> Result<(), String> {
    use ur_rpc::connection::connect;
    use ur_rpc::proto::ticket::DeleteMetaRequest;
    use ur_rpc::proto::ticket::ticket_service_client::TicketServiceClient;

    let channel = connect(port).await.map_err(|e| e.to_string())?;
    let mut client = TicketServiceClient::new(channel);
    client
        .delete_meta(DeleteMetaRequest {
            ticket_id: ticket_id.to_owned(),
            key: key.to_owned(),
        })
        .await
        .map_err(|e| {
            error!(port, %ticket_id, %key, error = %e, "v2: delete_ticket_meta failed");
            e.to_string()
        })?;
    Ok(())
}

/// Apply a metadata diff (set/delete) to a ticket.
///
/// Calls `set_ticket_meta` for each entry in `meta_set` and
/// `delete_ticket_meta` for each key in `meta_delete`. Returns `Err` on
/// the first failure.
async fn apply_meta_diff(
    port: u16,
    ticket_id: &str,
    meta_set: &[(String, String)],
    meta_delete: &[String],
) -> Result<(), String> {
    for (key, value) in meta_set {
        set_ticket_meta(port, ticket_id, key, value).await?;
    }
    for key in meta_delete {
        delete_ticket_meta(port, ticket_id, key).await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_runner() -> (CmdRunner, mpsc::UnboundedReceiver<Msg>) {
        let (tx, rx) = mpsc::unbounded_channel();
        let runner = CmdRunner::new(tx, 0, None, std::path::PathBuf::from("/tmp"));
        (runner, rx)
    }

    #[tokio::test]
    async fn quit_cmd_sends_quit_msg() {
        let (runner, mut rx) = make_runner();

        runner.execute(Cmd::Quit);

        let msg = rx.recv().await.unwrap();
        assert!(matches!(msg, Msg::Quit));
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

        let msg1 = rx.recv().await.unwrap();
        let msg2 = rx.recv().await.unwrap();
        assert!(matches!(msg1, Msg::Quit));
        assert!(matches!(msg2, Msg::Quit));
    }

    #[tokio::test]
    async fn fetch_tickets_sends_error_when_server_unavailable() {
        let (runner, mut rx) = make_runner();

        runner.execute(Cmd::Fetch(FetchCmd::Tickets {
            page_size: None,
            offset: None,
            include_children: None,
            statuses: vec![],
        }));

        let msg = rx.recv().await.unwrap();
        match msg {
            Msg::Data(data) => match *data {
                DataMsg::TicketsLoaded(Err(_)) => {} // expected
                other => panic!("expected Tickets error, got {other:?}"),
            },
            other => panic!("expected Data msg, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn fetch_detail_sends_error_when_server_unavailable() {
        let (runner, mut rx) = make_runner();

        runner.execute(Cmd::Fetch(FetchCmd::TicketDetail {
            ticket_id: "ur-test".to_string(),
            child_page_size: None,
            child_offset: None,
            child_status_filter: None,
        }));

        let msg = rx.recv().await.unwrap();
        match msg {
            Msg::Data(data) => match *data {
                DataMsg::DetailLoaded(result) => assert!(result.is_err()),
                other => panic!("expected DetailLoaded error, got {other:?}"),
            },
            other => panic!("expected Data msg, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn fetch_activities_sends_error_when_server_unavailable() {
        let (runner, mut rx) = make_runner();

        runner.execute(Cmd::Fetch(FetchCmd::Activities {
            ticket_id: "ur-test".to_string(),
            author_filter: None,
        }));

        let msg = rx.recv().await.unwrap();
        match msg {
            Msg::Data(data) => match *data {
                DataMsg::ActivitiesLoaded { ticket_id, result } => {
                    assert_eq!(ticket_id, "ur-test");
                    assert!(result.is_err());
                }
                other => panic!("expected ActivitiesLoaded error, got {other:?}"),
            },
            other => panic!("expected Data msg, got {other:?}"),
        }
    }

    /// set_pending_meta skips empty and whitespace-only values without
    /// attempting a gRPC call, so it returns Ok(()) for a map that contains
    /// only blank values even when the server is unavailable.
    #[tokio::test]
    async fn set_pending_meta_skips_blank_values() {
        let mut meta = std::collections::BTreeMap::new();
        meta.insert("ref".to_owned(), "".to_owned());
        meta.insert("key2".to_owned(), "   ".to_owned());
        meta.insert("key3".to_owned(), "\t\n".to_owned());

        // Port 0 — no server. If set_ticket_meta were called it would error.
        let result = set_pending_meta(0, "ur-test", &meta).await;
        assert!(
            result.is_ok(),
            "all-blank meta should be a no-op: {result:?}"
        );
    }

    /// exec_create sends a Created error (with ticket id in the message) when
    /// create_ticket fails, and preserves the pending ticket for retry.
    #[tokio::test]
    async fn exec_create_sends_created_error_when_server_unavailable() {
        let (runner, mut rx) = make_runner();

        let pending = super::super::msg::PendingTicket {
            project: "ur".to_owned(),
            title: "test ticket".to_owned(),
            ticket_type: "task".to_owned(),
            priority: 0,
            body: String::new(),
            parent_id: None,
            branch: None,
            meta: std::collections::BTreeMap::new(),
        };

        runner.execute(Cmd::TicketOp(TicketOpMsg::Create { pending }));

        let msg = rx.recv().await.unwrap();
        match msg {
            Msg::TicketOpResult(TicketOpResultMsg::Created { result, pending }) => {
                assert!(result.is_err(), "expected error from unavailable server");
                assert!(
                    pending.is_some(),
                    "pending should be preserved on create failure"
                );
            }
            other => panic!("expected Created result, got {other:?}"),
        }
    }

    /// set_pending_meta returns an error when a non-empty value triggers a
    /// set_ticket_meta call against an unavailable server.
    #[tokio::test]
    async fn set_pending_meta_errors_on_non_empty_value_with_no_server() {
        let mut meta = std::collections::BTreeMap::new();
        meta.insert("ref".to_owned(), "some-ref".to_owned());

        let result = set_pending_meta(0, "ur-test", &meta).await;
        assert!(
            result.is_err(),
            "expected connection error for non-empty meta"
        );
    }
}
