use std::time::Duration;

use urukui::api::Ticket;

use super::msg::{Msg, PlanOpMsg, PlanRollback, QueryTarget, Rollback, TicketOpMsg};

/// Commands returned by the update function to be executed by the command runner.
///
/// Commands represent side effects: async operations, I/O, timers, etc.
/// The update function is pure — it returns `Cmd` values instead of performing
/// effects directly. The command runner executes them and feeds results back
/// as `Msg` variants.
#[derive(Debug)]
pub enum Cmd {
    /// No operation — used when update produces no side effects.
    None,
    /// Execute multiple commands concurrently.
    Batch(Vec<Cmd>),
    /// Request the application to quit.
    Quit,
    /// Fetch data from the server.
    Fetch(FetchCmd),
    /// Execute a ticket operation (close, priority, create, etc.); on error
    /// the result carries `rollback` so update can undo the optimistic change.
    TicketOp {
        op: TicketOpMsg,
        rollback: Option<Rollback>,
    },
    /// Execute a feature or roadmap operation; on error the result carries
    /// `rollback`.
    PlanOp {
        op: PlanOpMsg,
        rollback: Option<PlanRollback>,
    },
    /// Change a queue; answers with `DataMsg::QueueOpDone`.
    QueueOp(crate::pages::queue_list::QueueOp),
    /// Stream `/api/events` for the rest of the session, reconnecting with
    /// backoff; sends `Msg::Live`, `Msg::Changed` (a `Reset` after each
    /// reconnect).
    SubscribeEvents,
    /// Merge the launch directory's list state into the state file.
    SaveState(crate::state::DirState),
    /// Send `msg` after `delay`.
    After { delay: Duration, msg: Box<Msg> },
    /// `PATCH /api/settings {theme}` (`None`: null, follow the OS); answers
    /// with `Msg::ThemeSaved`.
    SaveTheme {
        theme: Option<String>,
        previous: Option<String>,
    },
    /// Break out of the TEA loop and spawn $EDITOR for ticket creation.
    /// After the editor exits, the TEA loop re-enters with the parsed result.
    ///
    /// When `content` is `Some`, the editor opens with that pre-populated text
    /// instead of a blank template (used by the Edit action in the create menu).
    SpawnEditor {
        parent_id: Option<String>,
        project: Option<String>,
        content: Option<String>,
    },
    /// Break out of the TEA loop and spawn $EDITOR for editing an existing
    /// ticket (already fetched), its fields pre-populated as frontmatter.
    /// After saving, the changed fields are submitted (no action menu).
    EditTicket {
        ticket: Box<Ticket>,
        /// Text to reopen (a refused draft); `None` starts from the ticket.
        content: Option<String>,
    },
}

/// Data-fetching commands.
///
/// Each variant maps to a server route. The command runner spawns
/// an async task for each, and results arrive as `Msg::Data` variants.
#[derive(Debug, Clone)]
pub enum FetchCmd {
    /// Fetch the saved views.
    Views,
    /// Fetch `limit` rows of query `q` from `offset` for `target`
    /// (`QUERY_PAGE_LIMIT` when paging; a refresh reloads every loaded row).
    QueryTickets {
        target: QueryTarget,
        q: String,
        offset: u32,
        limit: u32,
    },
    /// Fetch a ticket's detail by ID.
    TicketDetail { ticket_id: String },
    /// Fetch activities for a specific ticket with optional author filter.
    Activities {
        ticket_id: String,
        author_filter: Option<String>,
    },
    /// Fetch a ticket to open in `$EDITOR`.
    TicketForEdit { ticket_id: String },
    /// Fetch the project keys.
    Projects,
    /// Fetch features in rank order: all, or one roadmap's.
    Features { roadmap: Option<String> },
    /// Fetch one feature.
    Feature { id: String },
    /// Fetch roadmaps in rank order: all, or one roadmap's children.
    Roadmaps { parent: Option<String> },
    /// Fetch one roadmap.
    Roadmap { id: String },
    /// Fetch the queues that have items.
    Queues,
    /// Fetch one queue's items.
    QueueItems { name: String },
    /// Fetch the settings shared with the web UI.
    Settings,
}

impl Cmd {
    /// Convenience: wrap multiple commands into a `Batch`, filtering out `None` variants.
    pub fn batch(cmds: Vec<Cmd>) -> Cmd {
        let filtered: Vec<Cmd> = cmds
            .into_iter()
            .filter(|c| !matches!(c, Cmd::None))
            .collect();
        match filtered.len() {
            0 => Cmd::None,
            1 => {
                // Unwrap is safe: we just checked length is 1
                filtered.into_iter().next().unwrap()
            }
            _ => Cmd::Batch(filtered),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn batch_filters_none() {
        let cmd = Cmd::batch(vec![Cmd::None, Cmd::None]);
        assert!(matches!(cmd, Cmd::None));
    }

    #[test]
    fn batch_unwraps_single() {
        let cmd = Cmd::batch(vec![Cmd::None, Cmd::Quit]);
        assert!(matches!(cmd, Cmd::Quit));
    }

    #[test]
    fn batch_keeps_multiple() {
        let cmd = Cmd::batch(vec![Cmd::Quit, Cmd::Quit]);
        assert!(matches!(cmd, Cmd::Batch(_)));
    }

    #[test]
    fn fetch_query_cmd_is_debug() {
        let cmd = Cmd::Fetch(FetchCmd::QueryTickets {
            target: QueryTarget::List,
            q: "status:all".into(),
            offset: 0,
            limit: 100,
        });
        let _ = format!("{cmd:?}");
    }
}
