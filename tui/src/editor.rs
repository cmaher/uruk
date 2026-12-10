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
use urukui::api::TicketDetail;

use crate::cmd::Cmd;
use crate::cmd_runner::CmdRunner;
use crate::context::TuiContext;
use crate::create_ticket;
use crate::model::Model;
use crate::msg::{Msg, OverlayMsg, TicketOpMsg};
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
        detail: Box<TicketDetail>,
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
            Cmd::EditTicket { detail } if request.is_none() => {
                request = Some(EditorRequest::Edit { detail });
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
        EditorRequest::Edit { detail } => {
            let current = detail.ticket;
            let content = create_ticket::serialize_ticket(&current);
            run_editor(terminal, &content)?
                .filter(|edited| *edited != content)
                .and_then(|edited| create_ticket::parse_ticket_file(&edited))
                .and_then(|edited| create_ticket::diff_update(&current, &edited))
                .map(|update| {
                    Msg::TicketOp(TicketOpMsg::UpdateFields {
                        ticket_id: current.id.clone(),
                        update: Box::new(update),
                    })
                })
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

/// The message for a written new ticket: the project picker when it names
/// no project, else the create menu. Fills in a placeholder title.
async fn created_msg(content: Option<String>) -> Option<Msg> {
    let mut pending = create_ticket::parse_ticket_file(&content?)?;
    if create_ticket::is_title_placeholder(&pending.title) {
        match create_ticket::resolve_title(&pending.body).await {
            Ok(title) => pending.title = title,
            Err(e) => tracing::debug!(error = %e, "title resolution failed; leaving placeholder"),
        }
    }
    let msg = if pending.project.is_empty() {
        OverlayMsg::OpenProjectPicker { pending }
    } else {
        OverlayMsg::OpenCreateActionMenu { pending }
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
                    detail: Box::new(crate::test_support::detail("p-1", "p")),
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
}
