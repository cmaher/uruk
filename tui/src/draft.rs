//! A ticket written in `$EDITOR` and not yet accepted by the server. The
//! exact text is kept so a parse error or a server refusal never loses it:
//! the action menu reopens on the draft and "Edit" goes back to the editor.

use urukui::api::Ticket;

use crate::cmd::Cmd;
use crate::components::banner::BannerVariant;
use crate::create_ticket;
use crate::model::{ActiveOverlay, Model};
use crate::msg::{Msg, OverlayMsg, PendingTicket, TicketOpMsg};
use crate::update::update;

/// Editor text and what it is for.
#[derive(Debug, Clone, PartialEq)]
pub struct Draft {
    pub content: String,
    pub kind: DraftKind,
}

#[derive(Debug, Clone, PartialEq)]
pub enum DraftKind {
    /// A new ticket.
    Create,
    /// Changes to an existing ticket (as it was when editing started).
    Edit { ticket: Box<Ticket> },
}

impl Draft {
    /// A new-ticket draft holding the pending ticket's text.
    pub fn create(pending: &PendingTicket) -> Self {
        Draft {
            content: create_ticket::serialize_pending(pending),
            kind: DraftKind::Create,
        }
    }
}

/// Open the action menu on `draft`.
pub fn open_menu(mut model: Model, draft: Draft) -> (Model, Vec<Cmd>) {
    model.open_overlay(ActiveOverlay::CreateActionMenu { draft, cursor: 0 });
    (model, vec![])
}

/// Show why `draft` was refused and reopen the action menu on it.
pub fn reject(model: Model, draft: Draft, error: String) -> (Model, Vec<Cmd>) {
    let variant = BannerVariant::Error;
    let (model, mut cmds) = update(
        model,
        Msg::BannerShow {
            message: error,
            variant,
        },
    );
    let (model, more) = open_menu(model, draft);
    cmds.extend(more);
    (model, cmds)
}

/// What submitting `draft` does: create the ticket, ask for its project,
/// apply the edit, or refuse it (`Err` carries the draft back with the
/// reason). `None` when there is nothing to send.
pub fn submit_msg(draft: Draft) -> Option<Msg> {
    let pending = match create_ticket::parse_ticket_file(&draft.content) {
        Ok(Some(pending)) => pending,
        Ok(None) => return None,
        Err(error) => return Some(Msg::Overlay(OverlayMsg::DraftRejected { draft, error })),
    };
    match &draft.kind {
        DraftKind::Create if pending.project.is_empty() => {
            Some(Msg::Overlay(OverlayMsg::OpenProjectPicker { pending }))
        }
        DraftKind::Create => Some(Msg::TicketOp(TicketOpMsg::Create { pending })),
        DraftKind::Edit { ticket } => {
            let update = create_ticket::diff_update(ticket, &pending)?;
            Some(Msg::TicketOp(TicketOpMsg::UpdateFields {
                ticket_id: ticket.id.clone(),
                update: Box::new(update),
                draft: Box::new(draft),
            }))
        }
    }
}

/// Go back to the editor on `draft`.
pub fn edit_cmd(draft: Draft) -> Cmd {
    match draft.kind {
        DraftKind::Create => Cmd::SpawnEditor {
            parent_id: None,
            project: None,
            content: Some(draft.content),
        },
        DraftKind::Edit { ticket } => Cmd::EditTicket {
            ticket,
            content: Some(draft.content),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn edit_draft(content: &str) -> Draft {
        Draft {
            content: content.into(),
            kind: DraftKind::Edit {
                ticket: Box::new(crate::test_support::ticket("p-1", "Old")),
            },
        }
    }

    #[test]
    fn unparseable_draft_is_rejected_with_its_text() {
        let draft = edit_draft("title: New\npriority: P1\n---\n");
        match submit_msg(draft.clone()) {
            Some(Msg::Overlay(OverlayMsg::DraftRejected { draft: back, error })) => {
                assert_eq!(back, draft);
                assert_eq!(error, "invalid priority: P1");
            }
            other => panic!("expected rejection, got {other:?}"),
        }
    }

    #[test]
    fn rejection_shows_the_error_and_reopens_the_menu_on_the_text() {
        let draft = edit_draft("title: New\ntype: bug\n---\n");
        let (model, _) = reject(Model::initial(), draft.clone(), "invalid type: bug".into());
        assert_eq!(model.banner.unwrap().message, "invalid type: bug");
        match model.active_overlay {
            Some(ActiveOverlay::CreateActionMenu { draft: open, .. }) => assert_eq!(open, draft),
            other => panic!("expected the action menu, got {other:?}"),
        }
    }

    #[test]
    fn edit_draft_submits_only_changes_and_carries_its_text() {
        let draft = edit_draft("title: New\n---\n");
        match submit_msg(draft.clone()) {
            Some(Msg::TicketOp(TicketOpMsg::UpdateFields {
                ticket_id,
                update,
                draft: carried,
            })) => {
                assert_eq!(ticket_id, "p-1");
                assert_eq!(update.title.as_deref(), Some("New"));
                assert_eq!(*carried, draft);
            }
            other => panic!("expected an update, got {other:?}"),
        }
    }
}
