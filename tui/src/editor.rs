//! `$EDITOR` hand-off for creating and editing tickets. The TEA loop
//! suspends the terminal, runs the editor on a temp file, and turns the
//! result into a message; no network calls happen here.

use std::io;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use crossterm::event;
use ratatui::Terminal;
use ratatui::backend::CrosstermBackend;
use urukui::api::Ticket;

use crate::cmd::Cmd;
use crate::cmd_runner::CmdRunner;
use crate::context::TuiContext;
use crate::create_ticket;
use crate::draft::{Draft, DraftKind};
use crate::model::Model;
use crate::msg::{Msg, OverlayMsg};
use crate::terminal::restore_terminal;
use crate::update::update;
use crate::view::view;

type Term = Terminal<CrosstermBackend<io::Stdout>>;

/// What the editor should open: a new ticket, or an existing one.
pub enum EditorRequest {
    Create {
        parent_id: Option<String>,
        project: Option<String>,
        content: Option<String>,
    },
    Edit {
        ticket: Box<Ticket>,
        content: Option<String>,
    },
}

/// Pull the first editor command out of `cmds` (searching batches) and
/// return it with the remaining commands.
pub fn split_editor_cmd(cmds: Vec<Cmd>) -> (Option<EditorRequest>, Vec<Cmd>) {
    let mut request = None;
    let mut rest = Vec::new();
    for c in cmds {
        match c {
            Cmd::SpawnEditor {
                parent_id,
                project,
                content,
            } if request.is_none() => {
                request = Some(EditorRequest::Create {
                    parent_id,
                    project,
                    content,
                });
            }
            Cmd::EditTicket { ticket, content } if request.is_none() => {
                request = Some(EditorRequest::Edit { ticket, content });
            }
            Cmd::Batch(batch) => {
                let (found, inner) = split_editor_cmd(batch);
                request = request.or(found);
                rest.push(Cmd::Batch(inner));
            }
            other => rest.push(other),
        }
    }
    (request, rest)
}

/// Run the editor for `request` and feed the outcome back through `update`.
pub async fn handle_editor_request(
    terminal: &mut Term,
    model: Model,
    request: EditorRequest,
    reader_paused: &Arc<AtomicBool>,
    cmd_runner: &CmdRunner,
    ctx: &TuiContext,
) -> anyhow::Result<Model> {
    reader_paused.store(true, Ordering::Release);
    let msg = match request {
        EditorRequest::Create {
            parent_id,
            project,
            content,
        } => {
            let template = content.unwrap_or_else(|| {
                create_ticket::generate_template(
                    project.as_deref().unwrap_or(""),
                    parent_id.as_deref(),
                )
            });
            created_msg(run_editor(terminal, &template)?).await
        }
        EditorRequest::Edit { ticket, content } => {
            let content = content.unwrap_or_else(|| create_ticket::serialize_ticket(&ticket));
            edited_msg(ticket, run_editor(terminal, &content)?)
        }
    };
    let model = match msg {
        Some(msg) => {
            let (model, cmds) = update(model, msg);
            cmd_runner.execute_all(cmds);
            model
        }
        None => model,
    };
    // Redraw (overlay included) before the reader resumes, so stray keys
    // cannot reach the loop before the overlay's handler is in place.
    terminal.draw(|frame| view(&model, frame, ctx))?;
    reader_paused.store(false, Ordering::Release);
    Ok(model)
}

/// The message for an edited ticket: the update of the changed fields, or
/// the draft refused (its text kept) when the front matter is unusable.
fn edited_msg(ticket: Box<Ticket>, content: Option<String>) -> Option<Msg> {
    let draft = Draft {
        content: content?,
        kind: DraftKind::Edit { ticket },
    };
    crate::draft::submit_msg(draft)
}

/// The message for a written new ticket: the project picker when it names
/// no project, else the create menu; a refused draft (its text kept) when
/// the front matter is unusable. Fills in a placeholder title.
async fn created_msg(content: Option<String>) -> Option<Msg> {
    let content = content?;
    let mut pending = match create_ticket::parse_ticket_file(&content) {
        Ok(pending) => pending?,
        Err(error) => {
            let draft = Draft {
                content,
                kind: DraftKind::Create,
            };
            return Some(Msg::Overlay(OverlayMsg::DraftRejected { draft, error }));
        }
    };
    if create_ticket::is_title_placeholder(&pending.title) {
        match create_ticket::resolve_title(&pending.body).await {
            Ok(title) => pending.title = title,
            Err(e) => tracing::debug!(error = %e, "title resolution failed; leaving placeholder"),
        }
    }
    let msg = if pending.project.is_empty() {
        OverlayMsg::OpenProjectPicker { pending }
    } else {
        OverlayMsg::OpenCreateActionMenu {
            draft: Draft::create(&pending),
        }
    };
    Some(Msg::Overlay(msg))
}

/// Open `$EDITOR` on `content`; the saved text, or `None` if the editor
/// failed or exited non-zero.
fn run_editor(terminal: &mut Term, content: &str) -> anyhow::Result<Option<String>> {
    let tmp_path = std::env::temp_dir().join(format!("urukui-ticket-{}.md", std::process::id()));
    std::fs::write(&tmp_path, content)?;

    restore_terminal();
    let editor = std::env::var("EDITOR").unwrap_or_else(|_| "vi".to_string());
    let status = std::process::Command::new(&editor).arg(&tmp_path).status();
    reinit_terminal(terminal)?;

    // Drop events buffered during the hand-off (mode-switch noise, stray keys).
    while event::poll(Duration::ZERO)? {
        let _ = event::read();
    }

    let saved = match status {
        Ok(exit) if exit.success() => Some(std::fs::read_to_string(&tmp_path)?),
        _ => None,
    };
    let _ = std::fs::remove_file(&tmp_path);
    Ok(saved)
}

/// Re-initialize the terminal after returning from an external editor.
fn reinit_terminal(terminal: &mut Term) -> anyhow::Result<()> {
    crossterm::terminal::enable_raw_mode()?;
    crossterm::execute!(io::stdout(), crossterm::terminal::EnterAlternateScreen)?;
    terminal.clear()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cmd::FetchCmd;

    #[test]
    fn editor_commands_are_pulled_out_of_batches() {
        let cmds = vec![
            Cmd::Fetch(FetchCmd::Views),
            Cmd::Batch(vec![
                Cmd::EditTicket {
                    ticket: Box::new(crate::test_support::ticket("p-1", "T")),
                    content: None,
                },
                Cmd::Fetch(FetchCmd::Projects),
            ]),
        ];
        let (request, rest) = split_editor_cmd(cmds);
        assert!(matches!(request, Some(EditorRequest::Edit { .. })));
        assert!(matches!(rest[0], Cmd::Fetch(FetchCmd::Views)));
        let Cmd::Batch(inner) = &rest[1] else {
            panic!("batch kept")
        };
        assert!(matches!(inner[..], [Cmd::Fetch(FetchCmd::Projects)]));
    }

    #[tokio::test]
    async fn new_ticket_without_project_asks_for_one() {
        let msg = created_msg(Some("title: T\n---\nbody\n".into())).await;
        assert!(matches!(
            msg,
            Some(Msg::Overlay(OverlayMsg::OpenProjectPicker { .. }))
        ));
        let msg = created_msg(Some("title: T\nproject: p\n---\n".into())).await;
        assert!(matches!(
            msg,
            Some(Msg::Overlay(OverlayMsg::OpenCreateActionMenu { .. }))
        ));
        assert!(created_msg(None).await.is_none());
    }

    #[tokio::test]
    async fn unparseable_new_ticket_keeps_its_text() {
        let text = "title: T\nproject: p\npriority: P1\n---\nbody\n";
        match created_msg(Some(text.into())).await {
            Some(Msg::Overlay(OverlayMsg::DraftRejected { draft, error })) => {
                assert_eq!(draft.content, text);
                assert_eq!(draft.kind, DraftKind::Create);
                assert_eq!(error, "invalid priority: P1");
            }
            other => panic!("expected a rejected draft, got {other:?}"),
        }
    }

    #[test]
    fn unparseable_edit_keeps_its_text_and_sends_nothing() {
        let ticket = Box::new(crate::test_support::ticket("p-1", "T"));
        let text = "title: New\ntype: bug\n---\n";
        match edited_msg(ticket, Some(text.into())) {
            Some(Msg::Overlay(OverlayMsg::DraftRejected { draft, error })) => {
                assert_eq!(draft.content, text);
                assert_eq!(error, "invalid type: bug");
            }
            other => panic!("expected a rejected draft, got {other:?}"),
        }
    }
}
