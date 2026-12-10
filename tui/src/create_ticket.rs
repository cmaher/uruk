//! Template generation and front-matter parsing for ticket creation via an external editor.
//!
//! The editor receives a temp file with front matter (title, project, type,
//! priority, parent, feature, branch) delimited by `---` from the body. This
//! module generates that template and parses the result back into the
//! fields of `POST /api/tickets` and `PATCH /api/tickets/:ref`.

use urukui::api::{Ticket, TicketType, UpdateTicket};

use crate::cmd::{Cmd, FetchCmd};
use crate::model::Model;
use crate::msg::PendingTicket;

const TITLE_PLACEHOLDER: &str = "<summarize>";
const DEFAULT_TICKET_TYPE: TicketType = TicketType::Task;
/// The server's default priority.
const DEFAULT_PRIORITY: u8 = 2;

/// Map a type name or alias (as the CLI accepts) to a ticket type.
pub fn parse_ticket_type(s: &str) -> Option<TicketType> {
    match s.trim() {
        "task" | "t" | "code" | "c" | "epic" => Some(TicketType::Task),
        "design" | "d" => Some(TicketType::Design),
        "reminder" | "r" => Some(TicketType::Reminder),
        _ => None,
    }
}

/// A priority from 0 to 4.
fn parse_priority(s: &str) -> Option<u8> {
    s.parse().ok().filter(|p| *p <= 4)
}

/// The template for a new ticket, with the project and parent filled in
/// when known.
pub fn generate_template(project: &str, parent: Option<&str>) -> String {
    let pending = PendingTicket {
        project: project.to_string(),
        title: TITLE_PLACEHOLDER.to_string(),
        ticket_type: DEFAULT_TICKET_TYPE,
        priority: DEFAULT_PRIORITY,
        body: String::new(),
        parent: parent.map(str::to_string),
        feature: None,
        branch: None,
    };
    serialize_pending(&pending)
}

/// Serialize a pending ticket into the editor format (inverse of
/// [`parse_ticket_file`]).
pub fn serialize_pending(p: &PendingTicket) -> String {
    let fields = [
        ("title", p.title.as_str()),
        ("project", p.project.as_str()),
        (
            "type",
            crate::components::type_menu::type_name(p.ticket_type),
        ),
        ("priority", &p.priority.to_string()),
        ("parent", p.parent.as_deref().unwrap_or("")),
        ("feature", p.feature.as_deref().unwrap_or("")),
        ("branch", p.branch.as_deref().unwrap_or("")),
    ]
    .map(|(k, v)| format!("{k}: {v}\n"))
    .concat();
    with_body(fields, &p.body)
}

/// Serialize an existing ticket for editing. The project is left out:
/// moving tickets between projects is not an edit.
pub fn serialize_ticket(t: &Ticket) -> String {
    let fields = [
        ("title", t.title.as_str()),
        (
            "type",
            crate::components::type_menu::type_name(t.ticket_type),
        ),
        ("priority", &t.priority.to_string()),
        ("parent", t.parent.as_deref().unwrap_or("")),
        ("feature", t.feature.as_deref().unwrap_or("")),
        ("branch", t.branch.as_deref().unwrap_or("")),
    ]
    .map(|(k, v)| format!("{k}: {v}\n"))
    .concat();
    with_body(fields, &t.body)
}

fn with_body(front_matter: String, body: &str) -> String {
    let body = body.trim();
    if body.is_empty() {
        format!("{front_matter}---\n\n")
    } else {
        format!("{front_matter}---\n{body}\n")
    }
}

/// Parse editor output into a `PendingTicket`. Absent or empty optional
/// fields are `None`; an absent project is empty (the caller resolves it).
///
/// Returns `Ok(None)` if the content is effectively empty, and an error
/// (`invalid priority: …`, `invalid type: …`) for a value it cannot use.
pub fn parse_ticket_file(content: &str) -> Result<Option<PendingTicket>, String> {
    if content.trim().is_empty() {
        return Ok(None);
    }
    let (front_matter, body) = match content.split_once("\n---") {
        Some((fm, b)) => (fm, b.strip_prefix('\n').unwrap_or(b).trim().to_string()),
        None => (content, String::new()),
    };
    let mut pending = PendingTicket {
        project: String::new(),
        title: String::new(),
        ticket_type: DEFAULT_TICKET_TYPE,
        priority: DEFAULT_PRIORITY,
        body,
        parent: None,
        feature: None,
        branch: None,
    };
    for line in front_matter.lines() {
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        let value = value.trim();
        let optional = (!value.is_empty()).then(|| value.to_string());
        match key.trim() {
            "title" => pending.title = value.to_string(),
            "project" => pending.project = value.to_string(),
            "type" => {
                pending.ticket_type =
                    parse_ticket_type(value).ok_or_else(|| format!("invalid type: {value}"))?;
            }
            "priority" => {
                pending.priority =
                    parse_priority(value).ok_or_else(|| format!("invalid priority: {value}"))?;
            }
            "parent" => pending.parent = optional,
            "feature" => pending.feature = optional,
            "branch" => pending.branch = optional,
            _ => {}
        }
    }
    Ok(Some(pending))
}

/// The update that turns `current` into the edited fields; `None` when
/// nothing changed.
pub fn diff_update(current: &Ticket, edited: &PendingTicket) -> Option<UpdateTicket> {
    fn changed<T: PartialEq + Clone>(old: &T, new: &T) -> Option<T> {
        (old != new).then(|| new.clone())
    }
    let update = UpdateTicket {
        title: changed(&current.title, &edited.title),
        body: changed(&current.body.trim().to_string(), &edited.body),
        ticket_type: changed(&current.ticket_type, &edited.ticket_type),
        priority: changed(&current.priority, &edited.priority),
        parent: changed(&current.parent, &edited.parent),
        feature: changed(&current.feature, &edited.feature),
        branch: changed(&current.branch, &edited.branch),
        ..UpdateTicket::default()
    };
    let any = update.title.is_some()
        || update.body.is_some()
        || update.ticket_type.is_some()
        || update.priority.is_some()
        || update.parent.is_some()
        || update.feature.is_some()
        || update.branch.is_some();
    any.then_some(update)
}

/// Returns `true` if the title is the placeholder or empty.
pub fn is_title_placeholder(title: &str) -> bool {
    let trimmed = title.trim();
    trimmed.is_empty() || trimmed == TITLE_PLACEHOLDER
}

/// Resolve a ticket title from the body by running `claude --model haiku --print`.
///
/// Falls back to a truncated body (first line, max 80 chars) if the command fails.
/// Returns an error only if the body is also empty.
pub async fn resolve_title(body: &str) -> anyhow::Result<String> {
    let prompt = format!(
        "Generate a concise ticket title (under 80 chars) for this description. \
         Output ONLY the title, nothing else:\n\n{body}"
    );
    let output = tokio::process::Command::new("claude")
        .args(["--model", "haiku", "--print", "-p", &prompt])
        .output()
        .await;

    match output {
        Ok(o) if o.status.success() => {
            let title = String::from_utf8_lossy(&o.stdout).trim().to_string();
            if !title.is_empty() {
                return Ok(title);
            }
        }
        Ok(o) => {
            tracing::debug!(
                status = %o.status,
                stderr = %String::from_utf8_lossy(&o.stderr),
                "claude title generation failed, falling back to truncation"
            );
        }
        Err(e) => {
            tracing::debug!(error = %e, "claude command not available, falling back to truncation");
        }
    }

    fallback_title(body)
}

/// Truncate the body to produce a fallback title (first line, max 80 chars).
///
/// Returns an error if the body is empty.
fn fallback_title(body: &str) -> anyhow::Result<String> {
    let trimmed = body.trim();
    if trimmed.is_empty() {
        anyhow::bail!("Cannot resolve title: body is empty and claude command failed");
    }
    let first_line = trimmed.lines().next().unwrap_or(trimmed);
    if first_line.chars().count() <= 80 {
        Ok(first_line.to_string())
    } else {
        let cut: String = first_line.chars().take(77).collect();
        Ok(format!("{cut}..."))
    }
}

// --- Flow orchestration ---

/// Start the create ticket flow (top-level ticket, no parent), defaulting
/// to the project of the working directory.
///
/// Emits `Cmd::SpawnEditor` which causes the TEA loop to break out, run
/// the editor, and re-enter with the parsed result.
pub fn start_create_flow(model: Model) -> (Model, Vec<Cmd>) {
    let project = model.default_project.clone();
    (
        model,
        vec![Cmd::SpawnEditor {
            parent_id: None,
            project,
            content: None,
        }],
    )
}

/// Start the create child ticket flow (child of the ticket on the detail page).
///
/// Emits `Cmd::SpawnEditor` with the parent's ID and project pre-filled.
pub fn start_create_child_flow(model: Model) -> (Model, Vec<Cmd>) {
    let Some(detail) = &model.ticket_detail else {
        return (model, vec![]);
    };
    let parent_id = detail.ticket_id.clone();
    let project = detail
        .data
        .data()
        .map(|d| d.detail.ticket.project.clone())
        .or_else(|| model.default_project.clone());
    (
        model,
        vec![Cmd::SpawnEditor {
            parent_id: Some(parent_id),
            project,
            content: None,
        }],
    )
}

/// Start editing a ticket: fetch it first, then open `$EDITOR` on it.
pub fn start_edit_flow(model: Model, ticket_id: String) -> (Model, Vec<Cmd>) {
    (
        model,
        vec![Cmd::Fetch(FetchCmd::TicketForEdit { ticket_id })],
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{LoadState, TicketDetailData, TicketDetailModel, TicketTableModel};

    fn pending() -> PendingTicket {
        PendingTicket {
            project: "uruk".into(),
            title: "Fix the bug".into(),
            ticket_type: TicketType::Design,
            priority: 1,
            body: "Line one\n\nLine two".into(),
            parent: Some("uruk-1".into()),
            feature: Some("F-3".into()),
            branch: Some("fix-bug".into()),
        }
    }

    #[test]
    fn template_names_every_field() {
        assert_eq!(
            generate_template("uruk", Some("uruk-9")),
            "title: <summarize>\nproject: uruk\ntype: task\npriority: 2\nparent: uruk-9\nfeature: \nbranch: \n---\n\n"
        );
    }

    #[test]
    fn pending_round_trips() {
        let p = pending();
        assert_eq!(parse_ticket_file(&serialize_pending(&p)), Ok(Some(p)));
    }

    #[test]
    fn empty_fields_are_none_and_defaults_apply() {
        let parsed = parse_ticket_file("title: T\nparent: \n---\n")
            .unwrap()
            .unwrap();
        assert_eq!(parsed.project, "");
        assert_eq!(parsed.parent, None);
        assert_eq!(parsed.ticket_type, TicketType::Task);
        assert_eq!(parsed.priority, 2);
        assert_eq!(parsed.body, "");
    }

    #[test]
    fn type_aliases_parse() {
        for (alias, expected) in [
            ("code", TicketType::Task),
            ("t", TicketType::Task),
            ("epic", TicketType::Task),
            ("d", TicketType::Design),
            ("r", TicketType::Reminder),
        ] {
            assert_eq!(parse_ticket_type(alias), Some(expected), "{alias}");
        }
    }

    #[test]
    fn unusable_priority_or_type_is_an_error_not_a_default() {
        for (text, error) in [
            ("title: T\npriority: P1\n---\n", "invalid priority: P1"),
            ("title: T\npriority: 5\n---\n", "invalid priority: 5"),
            ("title: T\ntype: bug\n---\n", "invalid type: bug"),
        ] {
            assert_eq!(parse_ticket_file(text), Err(error.to_string()), "{text}");
        }
    }

    #[test]
    fn empty_file_returns_none() {
        assert_eq!(parse_ticket_file(""), Ok(None));
        assert_eq!(parse_ticket_file("   \n  \n"), Ok(None));
    }

    #[test]
    fn edit_template_leaves_project_out() {
        let t = crate::test_support::ticket("uruk-2", "T");
        let s = serialize_ticket(&t);
        assert!(!s.contains("project:"));
        assert!(s.starts_with("title: T\ntype: task\npriority: 2\n"));
    }

    #[test]
    fn diff_sends_only_changed_fields_and_clears_emptied_ones() {
        let mut current = crate::test_support::ticket("uruk-2", "Old");
        current.branch = Some("b".into());
        current.body = "Body".into();
        let mut edited = parse_ticket_file(&serialize_ticket(&current))
            .unwrap()
            .unwrap();
        assert!(diff_update(&current, &edited).is_none(), "unchanged");
        edited.title = "New".into();
        edited.branch = None;
        edited.feature = Some("F-1".into());
        let update = diff_update(&current, &edited).unwrap();
        let json = serde_json::to_value(&update).unwrap();
        assert_eq!(
            json,
            serde_json::json!({"title": "New", "feature": "F-1", "branch": null})
        );
    }

    #[test]
    fn fallback_title_short_body_passthrough() {
        let title = fallback_title("This is a short body").unwrap();
        assert_eq!(title, "This is a short body");
    }

    #[test]
    fn fallback_title_long_body_truncates_with_ellipsis() {
        let body = "A".repeat(200);
        let title = fallback_title(&body).unwrap();
        assert_eq!(title.len(), 80);
        assert!(title.ends_with("..."));
    }

    #[test]
    fn fallback_title_uses_first_line_only() {
        let body = "First line title\nSecond line detail\nMore detail";
        let title = fallback_title(body).unwrap();
        assert_eq!(title, "First line title");
    }

    #[test]
    fn fallback_title_empty_body_errors() {
        assert!(fallback_title("").is_err());
        assert!(fallback_title("   \n  ").is_err());
    }

    #[test]
    fn is_title_placeholder_checks() {
        assert!(is_title_placeholder("<summarize>"));
        assert!(is_title_placeholder("  <summarize>  "));
        assert!(is_title_placeholder(""));
        assert!(!is_title_placeholder("A real title"));
    }

    #[test]
    fn start_create_flow_uses_the_cwd_project() {
        let mut model = Model::initial();
        model.default_project = Some("uruk".into());
        let (_, cmds) = start_create_flow(model);
        match &cmds[0] {
            Cmd::SpawnEditor {
                parent_id, project, ..
            } => {
                assert!(parent_id.is_none());
                assert_eq!(project.as_deref(), Some("uruk"));
            }
            other => panic!("expected SpawnEditor, got {other:?}"),
        }
    }

    #[test]
    fn start_create_child_flow_uses_the_parents_project() {
        let mut model = Model::initial();
        model.ticket_detail = Some(TicketDetailModel {
            ticket_id: "ur-abc".into(),
            data: LoadState::Loaded(TicketDetailData {
                detail: crate::test_support::detail("ur-abc", "ur"),
            }),
            activities: LoadState::NotLoaded,
            children_table: TicketTableModel::empty(),
            show_closed: false,
        });
        let (_, cmds) = start_create_child_flow(model);
        match &cmds[0] {
            Cmd::SpawnEditor {
                parent_id, project, ..
            } => {
                assert_eq!(parent_id.as_deref(), Some("ur-abc"));
                assert_eq!(project.as_deref(), Some("ur"));
            }
            other => panic!("expected SpawnEditor, got {other:?}"),
        }
    }

    #[test]
    fn start_create_child_flow_without_detail() {
        let (_, cmds) = start_create_child_flow(Model::initial());
        assert!(cmds.is_empty());
    }
}
