//! The project picker: a type-to-filter list over `Model::projects`, used to
//! file a new ticket whose frontmatter names no project and to scope the
//! ticket list (`p`). Filtering is in memory; no request per keystroke.

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use ratatui::buffer::Buffer;
use ratatui::layout::Rect;
use ratatui::style::Style;
use ratatui::text::{Line, Span};
use ratatui::widgets::Widget;

use crate::cmd::{Cmd, FetchCmd};
use crate::context::TuiContext;

use super::overlay::render_overlay;
use crate::input::FooterCommand;
use crate::model::{ActiveOverlay, LoadState, Model, PickerPurpose, ProjectChoice};
use crate::msg::{Msg, OverlayMsg};

/// One picker row: its label and what picking it means (`None`: all projects).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PickerRow {
    pub label: String,
    pub project: Option<String>,
}

/// Handle a key event for the project picker overlay (modal): printable keys
/// filter, arrows and Ctrl-N/Ctrl-P move, Enter picks, Esc cancels.
pub fn handle_key(key: KeyEvent) -> Msg {
    let ctrl = key.modifiers.contains(KeyModifiers::CONTROL);
    let msg = match key.code {
        KeyCode::Esc => OverlayMsg::ProjectPickerCancelled,
        KeyCode::Enter => OverlayMsg::ProjectPickerConfirm,
        KeyCode::Backspace => OverlayMsg::ProjectPickerBackspace,
        KeyCode::Down => OverlayMsg::ProjectPickerNavigate { delta: 1 },
        KeyCode::Up => OverlayMsg::ProjectPickerNavigate { delta: -1 },
        KeyCode::Char('n') if ctrl => OverlayMsg::ProjectPickerNavigate { delta: 1 },
        KeyCode::Char('p') if ctrl => OverlayMsg::ProjectPickerNavigate { delta: -1 },
        KeyCode::Char(c) if !ctrl && !key.modifiers.contains(KeyModifiers::ALT) => {
            OverlayMsg::ProjectPickerFilter(c)
        }
        _ => OverlayMsg::Consumed,
    };
    Msg::Overlay(msg)
}

/// Footer commands for the project picker overlay.
pub fn footer_commands() -> Vec<FooterCommand> {
    let cmd = |key: &str, description: &str| FooterCommand {
        key_label: key.to_string(),
        description: description.to_string(),
        common: false,
    };
    vec![
        cmd("type", "Filter"),
        cmd("↑/↓", "Navigate"),
        cmd("Enter", "Use project"),
        cmd("Esc", "Cancel"),
    ]
}

/// The rows matching `filter`: `All projects` (scope only), the cwd project
/// marked `(here)`, then the other projects by key. A project matches when
/// its key or name contains the filter, ignoring case; `All projects` only
/// while the filter is a prefix of "all", so letters typed for a project
/// reach the projects first.
pub fn rows(model: &Model, purpose: &PickerPurpose, filter: &str) -> Vec<PickerRow> {
    let filter = filter.to_lowercase();
    let matches = |text: &str| text.to_lowercase().contains(&filter);
    let mut rows = vec![];
    if matches!(purpose, PickerPurpose::Scope) && "all".starts_with(&filter) {
        rows.push(PickerRow {
            label: "All projects".to_string(),
            project: None,
        });
    }
    let mut projects: Vec<&ProjectChoice> =
        model.projects.data().map_or(vec![], |p| p.iter().collect());
    projects.sort_by(|a, b| a.key.cmp(&b.key));
    let here = model.default_project.as_deref();
    projects.sort_by_key(|p| Some(p.key.as_str()) != here);
    for p in projects {
        if !(matches(&p.key) || matches(&p.name)) {
            continue;
        }
        let mut label = p.key.clone();
        if p.name != p.key {
            label = format!("{label}  {}", p.name);
        }
        if Some(p.key.as_str()) == here {
            label.push_str(" (here)");
        }
        rows.push(PickerRow {
            label,
            project: Some(p.key.clone()),
        });
    }
    rows
}

/// Handle the picker's messages: opening uses the cached projects (loading
/// them first if needed); typing filters and puts the cursor on the first
/// match; picking files the pending ticket or scopes the list.
pub fn handle_overlay(mut model: Model, msg: OverlayMsg) -> (Model, Vec<Cmd>) {
    match msg {
        OverlayMsg::OpenProjectPicker { pending } => open(model, PickerPurpose::Create(pending)),
        OverlayMsg::OpenScopePicker => open(model, PickerPurpose::Scope),
        OverlayMsg::ProjectPickerFilter(c) => {
            edit_filter(&mut model, |f| f.push(c));
            (model, vec![])
        }
        OverlayMsg::ProjectPickerBackspace => {
            edit_filter(&mut model, |f| {
                f.pop();
            });
            (model, vec![])
        }
        OverlayMsg::ProjectPickerNavigate { delta } => {
            let count = picker_rows(&model).len();
            if let Some(ActiveOverlay::ProjectPicker { cursor, .. }) = &mut model.active_overlay {
                if delta > 0 && *cursor + 1 < count {
                    *cursor += 1;
                } else if delta < 0 && *cursor > 0 {
                    *cursor -= 1;
                }
            }
            (model, vec![])
        }
        OverlayMsg::ProjectPickerConfirm => confirm(model),
        OverlayMsg::ProjectPickerCancelled => {
            model.close_overlay();
            (model, vec![])
        }
        _ => (model, vec![]),
    }
}

fn open(mut model: Model, purpose: PickerPurpose) -> (Model, Vec<Cmd>) {
    let cursor = scope_row(&model, &purpose);
    model.open_overlay(ActiveOverlay::ProjectPicker {
        purpose,
        filter: String::new(),
        cursor,
    });
    if matches!(model.projects, LoadState::Loaded(_) | LoadState::Loading) {
        return (model, vec![]);
    }
    model.projects = LoadState::Loading;
    (model, vec![Cmd::Fetch(FetchCmd::Projects)])
}

/// The unfiltered row of the list's current scope (the pending request's,
/// else the active one): `All projects` when unscoped. 0 for create.
fn scope_row(model: &Model, purpose: &PickerPurpose) -> usize {
    if !matches!(purpose, PickerPurpose::Scope) {
        return 0;
    }
    let scope = model.ticket_list.pending_scope();
    rows(model, purpose, "")
        .iter()
        .position(|r| r.project == scope)
        .unwrap_or(0)
}

fn edit_filter(model: &mut Model, change: impl FnOnce(&mut String)) {
    if let Some(ActiveOverlay::ProjectPicker { filter, cursor, .. }) = &mut model.active_overlay {
        change(filter);
        *cursor = 0;
    }
}

/// The open picker's matching rows (none when no picker is open).
fn picker_rows(model: &Model) -> Vec<PickerRow> {
    match &model.active_overlay {
        Some(ActiveOverlay::ProjectPicker {
            purpose, filter, ..
        }) => rows(model, purpose, filter),
        _ => vec![],
    }
}

fn confirm(mut model: Model) -> (Model, Vec<Cmd>) {
    let Some(ActiveOverlay::ProjectPicker {
        purpose, cursor, ..
    }) = model.active_overlay.clone()
    else {
        return (model, vec![]);
    };
    let Some(row) = picker_rows(&model).into_iter().nth(cursor) else {
        return (model, vec![]);
    };
    model.close_overlay();
    match (purpose, row.project) {
        (PickerPurpose::Scope, scope) => crate::pages::tickets_list::pick_scope(model, scope),
        (PickerPurpose::Create(mut pending), Some(project)) => {
            pending.project = project;
            let draft = crate::draft::Draft::create(&pending);
            crate::overlay_update::handle_overlay(model, OverlayMsg::OpenCreateActionMenu { draft })
        }
        (PickerPurpose::Create(_), None) => (model, vec![]),
    }
}

/// Store fetched projects; a failure shows in the open picker.
pub fn apply_projects(
    mut model: Model,
    result: Result<Vec<ProjectChoice>, String>,
) -> (Model, Vec<Cmd>) {
    model.projects = match result {
        Ok(projects) => LoadState::Loaded(projects),
        Err(e) => LoadState::Error(e),
    };
    let count = picker_rows(&model).len();
    let home = match &model.active_overlay {
        Some(ActiveOverlay::ProjectPicker {
            purpose, filter, ..
        }) if filter.is_empty() => Some(scope_row(&model, purpose)),
        _ => None,
    };
    if let Some(ActiveOverlay::ProjectPicker { cursor, .. }) = &mut model.active_overlay {
        *cursor = home.unwrap_or(*cursor).min(count.saturating_sub(1));
    }
    (model, vec![])
}

/// Render the project picker: the filter line, then the matching rows.
pub fn render_project_picker(area: Rect, buf: &mut Buffer, ctx: &TuiContext, model: &Model) {
    let Some(ActiveOverlay::ProjectPicker { filter, cursor, .. }) = &model.active_overlay else {
        return;
    };
    let rows = picker_rows(model);
    let lines: Vec<String> = match &model.projects {
        LoadState::NotLoaded | LoadState::Loading => vec!["Loading...".to_string()],
        LoadState::Error(e) => vec![format!("Error: {e}")],
        LoadState::Loaded(_) if rows.is_empty() => vec!["No matching projects".to_string()],
        LoadState::Loaded(_) => rows.into_iter().map(|r| r.label).collect(),
    };
    let selectable = model.projects.is_loaded();
    let max_rows = area.height.saturating_sub(5).max(1) as usize;
    let first = (*cursor + 1).saturating_sub(max_rows);
    let shown = &lines[first..lines.len().min(first + max_rows)];

    let height = shown.len() as u16 + 3;
    let width = lines
        .iter()
        .map(|l| l.chars().count() as u16 + 4)
        .max()
        .unwrap_or(0)
        .clamp(30, area.width.saturating_sub(4).max(30));
    let inner = render_overlay(area, buf, ctx, " Project ", width, height);

    let theme = &ctx.theme;
    let normal = Style::default().fg(theme.base_content).bg(theme.base_200);
    let filter_area = Rect::new(inner.x, inner.y, inner.width, 1);
    Line::from(Span::raw(format!(" > {filter}")))
        .style(normal)
        .render(filter_area, buf);
    for (i, text) in shown.iter().enumerate() {
        let y = inner.y + 1 + i as u16;
        if y >= inner.y + inner.height {
            break;
        }
        let row_area = Rect::new(inner.x, y, inner.width, 1);
        let style = if selectable && first + i == *cursor {
            Style::default().fg(theme.primary_content).bg(theme.primary)
        } else {
            normal
        };
        buf.set_style(row_area, style);
        Line::from(Span::raw(format!(" {text}")))
            .style(style)
            .render(row_area, buf);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::msg::PendingTicket;
    use urukui::api::TicketType;

    fn choice(key: &str, name: &str) -> ProjectChoice {
        ProjectChoice {
            key: key.into(),
            name: name.into(),
        }
    }

    /// A model in project `uruk` with projects loaded.
    fn model() -> Model {
        let mut model = Model::initial();
        model.default_project = Some("uruk".into());
        model.projects = LoadState::Loaded(vec![
            choice("web", "Website"),
            choice("uruk", "uruk"),
            choice("api", "Backend"),
        ]);
        model
    }

    fn labels(model: &Model, purpose: &PickerPurpose, filter: &str) -> Vec<String> {
        rows(model, purpose, filter)
            .into_iter()
            .map(|r| r.label)
            .collect()
    }

    fn send(model: Model, msgs: &[OverlayMsg]) -> (Model, Vec<Cmd>) {
        let mut out = (model, vec![]);
        for msg in msgs {
            out = handle_overlay(out.0, msg.clone());
        }
        out
    }

    #[test]
    fn keys_filter_move_pick_and_cancel() {
        let key = |code, mods| handle_key(KeyEvent::new(code, mods));
        let none = KeyModifiers::NONE;
        let ctrl = KeyModifiers::CONTROL;
        let cases = [
            (key(KeyCode::Esc, none), OverlayMsg::ProjectPickerCancelled),
            (key(KeyCode::Enter, none), OverlayMsg::ProjectPickerConfirm),
            (
                key(KeyCode::Char('j'), none),
                OverlayMsg::ProjectPickerFilter('j'),
            ),
            (
                key(KeyCode::Char(' '), none),
                OverlayMsg::ProjectPickerFilter(' '),
            ),
            (
                key(KeyCode::Backspace, none),
                OverlayMsg::ProjectPickerBackspace,
            ),
            (
                key(KeyCode::Down, none),
                OverlayMsg::ProjectPickerNavigate { delta: 1 },
            ),
            (
                key(KeyCode::Char('n'), ctrl),
                OverlayMsg::ProjectPickerNavigate { delta: 1 },
            ),
            (
                key(KeyCode::Char('p'), ctrl),
                OverlayMsg::ProjectPickerNavigate { delta: -1 },
            ),
        ];
        for (got, want) in cases {
            assert_eq!(format!("{got:?}"), format!("{:?}", Msg::Overlay(want)));
        }
    }

    #[test]
    fn scope_rows_are_all_then_here_then_by_key() {
        assert_eq!(
            labels(&model(), &PickerPurpose::Scope, ""),
            [
                "All projects",
                "uruk (here)",
                "api  Backend",
                "web  Website"
            ]
        );
    }

    #[test]
    fn filter_matches_key_or_name_ignoring_case() {
        let m = model();
        assert_eq!(labels(&m, &PickerPurpose::Scope, "WEB"), ["web  Website"]);
        assert_eq!(labels(&m, &PickerPurpose::Scope, "back"), ["api  Backend"]);
        assert_eq!(labels(&m, &PickerPurpose::Scope, "all"), ["All projects"]);
        assert!(labels(&m, &PickerPurpose::Scope, "zzz").is_empty());
    }

    #[test]
    fn typing_moves_the_cursor_to_the_first_match_and_enter_scopes() {
        let mut m = model();
        m.ticket_list.query = "is:open".into();
        let (m, cmds) = send(
            m,
            &[
                OverlayMsg::OpenScopePicker,
                OverlayMsg::ProjectPickerNavigate { delta: 1 },
                OverlayMsg::ProjectPickerFilter('w'),
            ],
        );
        assert!(cmds.is_empty(), "cached projects: no fetch");
        assert!(matches!(
            m.active_overlay,
            Some(ActiveOverlay::ProjectPicker { cursor: 0, .. })
        ));
        let (m, cmds) = send(m, &[OverlayMsg::ProjectPickerConfirm]);
        assert!(m.active_overlay.is_none());
        let Some(Cmd::Fetch(FetchCmd::QueryTickets { q, offset, .. })) = cmds.first() else {
            panic!("expected a list query, got {cmds:?}");
        };
        assert_eq!((q.as_str(), *offset), ("is:open project:web", 0));
    }

    #[test]
    fn picking_all_projects_drops_the_scope() {
        let mut m = model();
        m.ticket_list.query = "is:open".into();
        m.ticket_list.scope = Some("uruk".into());
        let (_, cmds) = send(
            m,
            &[
                OverlayMsg::OpenScopePicker,
                OverlayMsg::ProjectPickerNavigate { delta: -1 },
                OverlayMsg::ProjectPickerConfirm,
            ],
        );
        let Some(Cmd::Fetch(FetchCmd::QueryTickets { q, .. })) = cmds.first() else {
            panic!("expected a list query, got {cmds:?}");
        };
        assert_eq!(q, "is:open");
    }

    #[test]
    fn backspace_widens_the_filter_and_navigation_stays_in_matches() {
        let (m, _) = send(
            model(),
            &[
                OverlayMsg::OpenScopePicker,
                OverlayMsg::ProjectPickerFilter('a'),
                OverlayMsg::ProjectPickerFilter('p'),
                OverlayMsg::ProjectPickerNavigate { delta: 1 },
            ],
        );
        assert_eq!(picker_rows(&m).len(), 1, "only api");
        assert!(matches!(
            m.active_overlay,
            Some(ActiveOverlay::ProjectPicker { cursor: 0, .. })
        ));
        let (m, _) = send(m, &[OverlayMsg::ProjectPickerBackspace]);
        assert_eq!(picker_rows(&m).len(), 2, "a: All projects, api");
    }

    #[test]
    fn letters_reach_projects_before_all_projects() {
        let mut m = Model::initial();
        m.projects = LoadState::Loaded(vec![
            choice("pgx", "pgx"),
            choice("beta", "beta"),
            choice("web", "web"),
        ]);
        assert_eq!(labels(&m, &PickerPurpose::Scope, "p"), ["pgx"]);
        assert_eq!(
            labels(&m, &PickerPurpose::Scope, "A"),
            ["All projects", "beta"]
        );
        assert_eq!(labels(&m, &PickerPurpose::Scope, "all"), ["All projects"]);
        assert!(labels(&m, &PickerPurpose::Scope, "proj").is_empty());
    }

    fn opened_cursor(m: Model) -> usize {
        match send(m, &[OverlayMsg::OpenScopePicker]).0.active_overlay {
            Some(ActiveOverlay::ProjectPicker { cursor, .. }) => cursor,
            other => panic!("expected the picker, got {other:?}"),
        }
    }

    #[test]
    fn the_cursor_opens_on_the_current_scope() {
        // Rows: All projects, uruk (here), api, web.
        assert_eq!(opened_cursor(model()), 0, "unscoped: All projects");
        let mut m = model();
        m.ticket_list.scope = Some("web".into());
        assert_eq!(opened_cursor(m), 3);
        let mut m = model();
        m.ticket_list.scope = Some("uruk".into());
        let (m, _) = crate::pages::tickets_list::pick_scope(m, Some("api".into()));
        assert_eq!(opened_cursor(m), 2, "the pending pick's scope");
    }

    #[test]
    fn projects_loading_after_open_move_the_cursor_to_the_scope() {
        let mut m = Model::initial();
        m.default_project = Some("uruk".into());
        m.ticket_list.scope = Some("web".into());
        let (m, _) = send(m, &[OverlayMsg::OpenScopePicker]);
        let (m, _) = apply_projects(m, Ok(vec![choice("uruk", "uruk"), choice("web", "web")]));
        assert!(matches!(
            m.active_overlay,
            Some(ActiveOverlay::ProjectPicker { cursor: 2, .. })
        ));
    }

    #[test]
    fn opening_without_projects_fetches_them_once() {
        let (m, cmds) = send(Model::initial(), &[OverlayMsg::OpenScopePicker]);
        assert!(matches!(cmds[..], [Cmd::Fetch(FetchCmd::Projects)]));
        assert!(m.projects.is_loading());
        let (m, _) = apply_projects(m, Err("internal: boom".into()));
        assert!(matches!(m.projects, LoadState::Error(_)));
        let (_, cmds) = send(m, &[OverlayMsg::OpenScopePicker]);
        assert!(
            matches!(cmds[..], [Cmd::Fetch(FetchCmd::Projects)]),
            "retry"
        );
    }

    #[test]
    fn create_picker_filters_and_files_the_pending_ticket() {
        let pending = PendingTicket {
            project: String::new(),
            title: "T".into(),
            ticket_type: TicketType::Task,
            priority: 2,
            body: String::new(),
            parent: None,
            feature: None,
            branch: None,
        };
        let (m, _) = send(
            model(),
            &[
                OverlayMsg::OpenProjectPicker { pending },
                OverlayMsg::ProjectPickerFilter('e'),
            ],
        );
        let rows: Vec<_> = picker_rows(&m).into_iter().map(|r| r.label).collect();
        assert_eq!(
            rows,
            ["api  Backend", "web  Website"],
            "no All projects row"
        );
        let (m, _) = send(
            m,
            &[
                OverlayMsg::ProjectPickerNavigate { delta: 1 },
                OverlayMsg::ProjectPickerConfirm,
            ],
        );
        match &m.active_overlay {
            Some(ActiveOverlay::CreateActionMenu { draft, .. }) => {
                assert!(draft.content.contains("project: web\n"))
            }
            other => panic!("expected create menu, got {other:?}"),
        }
    }
}
