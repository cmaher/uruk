//! Wire types for the uruk-server routes the TUI uses.
//!
//! Mirrors `packages/contract/src` (tickets, planning, projects, views,
//! settings, events). Only the fields the TUI reads are declared; unknown
//! fields are ignored, and each enum has an `Unknown` catch-all so a newer
//! server never breaks deserialization.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TicketStatus {
    Open,
    InProgress,
    InReview,
    ToVerify,
    Closed,
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TicketType {
    Task,
    Design,
    Reminder,
    #[serde(other)]
    Unknown,
}

/// Feature and roadmap status.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlanStatus {
    Backlog,
    Planned,
    InProgress,
    Completed,
    Canceled,
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EdgeKind {
    Blocks,
    RelatesTo,
    #[serde(other)]
    Unknown,
}

/// For `blocks`, `Outgoing` means this ticket blocks `other`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EdgeDirection {
    Outgoing,
    Incoming,
    #[serde(other)]
    Unknown,
}

/// What a live-update event says changed; `Reset` (and `Unknown`) mean refetch everything.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChangeKind {
    Ticket,
    Feature,
    Roadmap,
    Project,
    View,
    Settings,
    Queue,
    Reset,
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Ticket {
    pub id: String,
    pub project: String,
    pub repo: Option<String>,
    pub feature: Option<String>,
    pub parent: Option<String>,
    #[serde(rename = "type")]
    pub ticket_type: TicketType,
    pub status: TicketStatus,
    pub priority: u8,
    pub rank: String,
    pub title: String,
    pub body: String,
    pub branch: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub children_total: u32,
    pub children_closed: u32,
    /// True when any transitive blocker is not closed.
    pub blocked: bool,
    /// The agent session holding the ticket, if any.
    #[serde(default)]
    pub claim: Option<TicketClaim>,
}

/// The agent session holding a ticket.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct TicketClaim {
    /// `<harness>@<host>#<session>`
    pub name: String,
    pub last_seen_at: String,
    /// No heartbeat for 30 minutes: another session may take the ticket.
    pub stale: bool,
    #[serde(default)]
    pub worker: Option<ClaimWorker>,
}

/// The session's worker a claimed ticket is assigned to.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct ClaimWorker {
    pub name: String,
    pub agent_type: Option<String>,
    pub last_seen_at: String,
    /// Live and unseen for a while.
    pub quiet: bool,
}

/// A list entry; `depth` is present only for tree listings.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct TicketListItem {
    #[serde(flatten)]
    pub ticket: Ticket,
    pub depth: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct TicketDetail {
    #[serde(flatten)]
    pub ticket: Ticket,
    pub meta: BTreeMap<String, String>,
    pub edges: Vec<Edge>,
    pub activities: Vec<Activity>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Edge {
    pub kind: EdgeKind,
    pub direction: EdgeDirection,
    pub other: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Activity {
    pub timestamp: String,
    pub author: String,
    pub message: String,
    pub meta: BTreeMap<String, String>,
}

/// One page of a query plus how many tickets match in all.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct TicketQueryResponse {
    pub tickets: Vec<Ticket>,
    pub total: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Project {
    pub key: String,
    pub name: String,
    pub root_dir: Option<String>,
    /// Set while the project is archived.
    pub archived_at: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Repo {
    pub project: String,
    pub name: String,
    pub path: String,
}

/// The project (and repo) whose root contains a directory.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct ResolveCwd {
    pub project: Project,
    pub repo: Option<Repo>,
}

/// A saved ticket query.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct View {
    pub id: String,
    pub name: String,
    pub query: String,
    /// Empty: the client's default columns.
    pub columns: Vec<String>,
    pub rank: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct TicketCounts {
    pub open: u32,
    pub in_progress: u32,
    pub in_review: u32,
    pub to_verify: u32,
    pub closed: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct FeatureCounts {
    pub backlog: u32,
    pub planned: u32,
    pub in_progress: u32,
    pub completed: u32,
    pub canceled: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Feature {
    /// `mcraft-F1`, or `F-93` for a general item.
    pub id: String,
    /// The project key; `None` for a general item.
    pub project: Option<String>,
    pub title: String,
    pub body: String,
    pub status: PlanStatus,
    pub rank: String,
    pub roadmap: Option<String>,
    pub ticket_counts: TicketCounts,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Roadmap {
    /// `mcraft-R1`, or `R-14` for a general item.
    pub id: String,
    /// The project key; `None` for a general item.
    pub project: Option<String>,
    pub title: String,
    pub body: String,
    pub status: PlanStatus,
    pub rank: String,
    pub parent: Option<String>,
    pub feature_counts: FeatureCounts,
    /// Tickets under this roadmap's features, recursive over child roadmaps.
    pub ticket_counts: TicketCounts,
}

/// A queue with at least one item, closed ones included (`GET /api/queues`);
/// `items` counts the visible ones, so it can be 0.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct QueueName {
    pub name: String,
    pub items: u32,
}

/// How many of a queue item's leaves are in each state.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct LeafCounts {
    pub ready: u32,
    pub blocked: u32,
    pub in_progress: u32,
    pub in_review: u32,
    pub stale: u32,
    pub to_verify: u32,
}

/// One queue entry, in queue order (`GET /api/queues/:name`).
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct QueueItem {
    pub id: String,
    pub title: String,
    pub status: TicketStatus,
    /// 1-based among the returned items.
    pub position: u32,
    pub project: String,
    pub counts: LeafCounts,
}

/// Settings shared with the web UI; `theme` is a daisyUI name or `None`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct UiSettings {
    pub theme: Option<String>,
}

/// One `data:` message on `GET /api/events`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct ChangeEvent {
    pub kind: ChangeKind,
    pub ids: Vec<String>,
}

// ── Requests ────────────────────────────────────────────────────────────

/// `POST /api/tickets`.
#[derive(Debug, Clone, Default, Serialize)]
pub struct CreateTicket {
    pub project: String,
    pub title: String,
    #[serde(rename = "type", skip_serializing_if = "Option::is_none")]
    pub ticket_type: Option<TicketType>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub priority: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub feature: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
}

/// `PATCH /api/tickets/:ref`. For the nullable fields `Some(None)` clears
/// the value and `None` leaves it unchanged.
#[derive(Debug, Clone, Default, Serialize)]
pub struct UpdateTicket {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body: Option<String>,
    #[serde(rename = "type", skip_serializing_if = "Option::is_none")]
    pub ticket_type: Option<TicketType>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<TicketStatus>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub priority: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent: Option<Option<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub feature: Option<Option<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub branch: Option<Option<String>>,
    /// Allow closing a ticket that has open children.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub force: Option<bool>,
}

/// `PATCH /api/features/:ref`.
#[derive(Debug, Clone, Default, Serialize)]
pub struct UpdateFeature {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<PlanStatus>,
}

/// `PATCH /api/roadmaps/:ref`.
pub type UpdateRoadmap = UpdateFeature;

/// Place an item directly before or after a sibling: `{"before": ref}` or `{"after": ref}`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Rank {
    Before(String),
    After(String),
}

/// `POST /api/queues/:name/items`: tickets added at the end, in order.
#[derive(Debug, Clone, Serialize)]
pub struct AddQueueItems {
    pub tickets: Vec<String>,
}

/// The reply to `AddQueueItems`: the added items (`wake`, for CLIs that run rex, is ignored).
#[derive(Debug, Clone, Deserialize)]
pub struct AddedQueueItems {
    pub items: Vec<QueueItem>,
}

/// `POST /api/tickets/:ref/activities`.
#[derive(Debug, Clone, Serialize)]
pub struct AddActivity {
    pub author: String,
    pub message: String,
}

/// `PATCH /api/settings`: `Some(None)` clears the theme.
#[derive(Debug, Clone, Default, Serialize)]
pub struct UpdateSettings {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub theme: Option<Option<String>>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unknown_enum_values_and_fields_are_tolerated() {
        let event: ChangeEvent =
            serde_json::from_str(r#"{"kind":"brain","ids":["x"],"extra":1}"#).unwrap();
        assert_eq!(event.kind, ChangeKind::Unknown);
        let status: TicketStatus = serde_json::from_str(r#""archived""#).unwrap();
        assert_eq!(status, TicketStatus::Unknown);
        let status: TicketStatus = serde_json::from_str(r#""to_verify""#).unwrap();
        assert_eq!(status, TicketStatus::ToVerify);
        let counts: TicketCounts = serde_json::from_str(r#"{"to_verify":2}"#).unwrap();
        assert_eq!(counts.to_verify, 2);
    }

    #[test]
    fn queue_wire_types_match_the_contract() {
        let item: QueueItem = serde_json::from_str(
            r#"{"id":"uruk-1","title":"T","status":"in_review","position":2,"project":"uruk",
                "counts":{"ready":1,"blocked":0,"in_progress":2,"in_review":0,"stale":0,"to_verify":3}}"#,
        )
        .unwrap();
        assert_eq!(item.status, TicketStatus::InReview);
        assert_eq!((item.counts.ready, item.counts.to_verify), (1, 3));
        let name: QueueName = serde_json::from_str(r#"{"name":"main","items":4}"#).unwrap();
        assert_eq!(name.items, 4);
        let event: ChangeEvent =
            serde_json::from_str(r#"{"kind":"queue","ids":["main"]}"#).unwrap();
        assert_eq!(event.kind, ChangeKind::Queue);
        let add = serde_json::to_string(&AddQueueItems {
            tickets: vec!["a".into()],
        })
        .unwrap();
        assert_eq!(add, r#"{"tickets":["a"]}"#);
    }

    #[test]
    fn requests_serialize_like_the_contract() {
        let rank = serde_json::to_string(&Rank::Before("uruk-1".into())).unwrap();
        assert_eq!(rank, r#"{"before":"uruk-1"}"#);
        let update = UpdateTicket {
            status: Some(TicketStatus::InProgress),
            parent: Some(None),
            ..UpdateTicket::default()
        };
        let json = serde_json::to_string(&update).unwrap();
        assert_eq!(json, r#"{"status":"in_progress","parent":null}"#);
        let clear = serde_json::to_string(&UpdateSettings { theme: Some(None) }).unwrap();
        assert_eq!(clear, r#"{"theme":null}"#);
    }
}
