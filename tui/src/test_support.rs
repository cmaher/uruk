//! Fixtures shared by unit tests.

use urukui::api::{Ticket, TicketListItem, TicketStatus, TicketType, View};

/// An open, unblocked task with no children.
pub fn ticket(id: &str, title: &str) -> Ticket {
    Ticket {
        id: id.to_string(),
        project: "test".to_string(),
        repo: None,
        feature: None,
        parent: None,
        ticket_type: TicketType::Task,
        status: TicketStatus::Open,
        priority: 2,
        rank: String::new(),
        title: title.to_string(),
        body: String::new(),
        branch: None,
        created_at: String::new(),
        updated_at: String::new(),
        children_total: 0,
        children_closed: 0,
        blocked: false,
        claim: None,
    }
}

/// A table row wrapping [`ticket`].
pub fn row(id: &str, title: &str) -> TicketListItem {
    TicketListItem {
        ticket: ticket(id, title),
        depth: None,
    }
}

/// `n` rows with IDs `t-0` … `t-{n-1}`.
pub fn rows(n: usize) -> Vec<TicketListItem> {
    (0..n)
        .map(|i| row(&format!("t-{i}"), &format!("Ticket {i}")))
        .collect()
}

pub fn view(id: &str, name: &str, query: &str, rank: &str) -> View {
    View {
        id: id.to_string(),
        name: name.to_string(),
        query: query.to_string(),
        columns: vec![],
        rank: rank.to_string(),
    }
}

/// A ticket detail with no meta, edges or activities.
pub fn detail(id: &str, project: &str) -> urukui::api::TicketDetail {
    let mut ticket = ticket(id, "Parent");
    ticket.project = project.to_string();
    urukui::api::TicketDetail {
        ticket,
        meta: Default::default(),
        edges: vec![],
        activities: vec![],
    }
}

/// The project a feature or roadmap ID names: `web-F1` is in `web`, `F-1` in none.
fn plan_project(id: &str) -> Option<String> {
    let (project, number) = id.rsplit_once('-')?;
    number.starts_with(['F', 'R']).then(|| project.to_string())
}

/// A backlog feature with no tickets.
pub fn feature(id: &str, roadmap: Option<&str>) -> urukui::api::Feature {
    urukui::api::Feature {
        id: id.to_string(),
        project: plan_project(id),
        title: format!("Feature {id}"),
        body: String::new(),
        status: urukui::api::PlanStatus::Backlog,
        rank: String::new(),
        roadmap: roadmap.map(str::to_string),
        ticket_counts: Default::default(),
    }
}

/// A backlog roadmap with no features.
pub fn roadmap(id: &str, parent: Option<&str>) -> urukui::api::Roadmap {
    urukui::api::Roadmap {
        id: id.to_string(),
        project: plan_project(id),
        title: format!("Roadmap {id}"),
        body: String::new(),
        status: urukui::api::PlanStatus::Backlog,
        rank: String::new(),
        parent: parent.map(str::to_string),
        feature_counts: Default::default(),
        ticket_counts: Default::default(),
    }
}

/// A key press with no modifiers.
pub fn key(code: crossterm::event::KeyCode) -> crossterm::event::KeyEvent {
    crossterm::event::KeyEvent::new(code, crossterm::event::KeyModifiers::NONE)
}
