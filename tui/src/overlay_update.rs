//! Overlay message handling for the v2 update loop.
//!
//! Each overlay open message sets `model.active_overlay`. Each
//! close/cancel/select message clears the overlay. Internal navigation messages
//! mutate the overlay state in-place.

use super::cmd::{Cmd, FetchCmd};
use super::components::create_action_menu::{action_at, action_count};
use super::components::goto_menu::resolve_goto_target;
use super::components::priority_picker::{cursor_to_priority, priority_count, priority_to_cursor};
use super::components::settings_overlay::{build_settings_state, selected_theme_name, snap_cursor};
use super::components::type_menu::{cursor_to_type, type_count, type_to_cursor};
use super::model::{ActiveOverlay, LoadState, Model, SettingsLevel};
use super::msg::{GotoTarget, OverlayMsg};
use super::navigation::PageId;

/// Handle an overlay message, returning updated model and commands.
pub fn handle_overlay(model: Model, msg: OverlayMsg) -> (Model, Vec<Cmd>) {
    match msg {
        OverlayMsg::Consumed => (model, vec![]),

        // === Priority Picker ===
        OverlayMsg::OpenPriorityPicker { .. }
        | OverlayMsg::PriorityPickerNavigate { .. }
        | OverlayMsg::PriorityPickerConfirm
        | OverlayMsg::PriorityPickerQuickSelect { .. }
        | OverlayMsg::PrioritySelected { .. }
        | OverlayMsg::PriorityCancelled => handle_priority_overlay(model, msg),

        // === Type Menu ===
        OverlayMsg::OpenTypeMenu { .. }
        | OverlayMsg::TypeMenuNavigate { .. }
        | OverlayMsg::TypeMenuConfirm
        | OverlayMsg::TypeMenuQuickSelect { .. }
        | OverlayMsg::TypeSelected { .. }
        | OverlayMsg::TypeMenuCancelled => handle_type_overlay(model, msg),

        // === Goto Menu ===
        OverlayMsg::OpenGotoMenu { .. }
        | OverlayMsg::GotoMenuNavigate { .. }
        | OverlayMsg::GotoMenuConfirm
        | OverlayMsg::GotoMenuQuickSelect { .. }
        | OverlayMsg::GotoSelected(_)
        | OverlayMsg::GotoCancelled => handle_goto_overlay(model, msg),

        // === View Picker ===
        OverlayMsg::OpenViewPicker
        | OverlayMsg::ViewPickerNavigate { .. }
        | OverlayMsg::ViewPickerConfirm
        | OverlayMsg::ViewPickerQuickSelect { .. }
        | OverlayMsg::ViewPickerCancelled => handle_view_picker_overlay(model, msg),

        // === Query Input ===
        OverlayMsg::OpenQueryInput
        | OverlayMsg::QueryInputChar(_)
        | OverlayMsg::QueryInputBackspace
        | OverlayMsg::QueryInputSubmit
        | OverlayMsg::QueryInputCancelled => handle_query_input_overlay(model, msg),

        // === Force Close Confirm ===
        OverlayMsg::OpenForceCloseConfirm { .. }
        | OverlayMsg::ForceCloseConfirmYes
        | OverlayMsg::ForceCloseConfirmed { .. }
        | OverlayMsg::ForceCloseCancelled => handle_force_close_overlay(model, msg),

        // === Create Action Menu ===
        OverlayMsg::OpenCreateActionMenu { .. }
        | OverlayMsg::CreateActionNavigate { .. }
        | OverlayMsg::CreateActionConfirm
        | OverlayMsg::CreateActionQuickSelect { .. }
        | OverlayMsg::CreateActionSelected(_) => handle_create_action_overlay(model, msg),

        // === Project Picker ===
        OverlayMsg::OpenProjectPicker { .. }
        | OverlayMsg::ProjectPickerNavigate { .. }
        | OverlayMsg::ProjectPickerConfirm
        | OverlayMsg::ProjectPickerCancelled => handle_project_picker_overlay(model, msg),

        // === Activity Input ===
        OverlayMsg::OpenActivityInput { .. }
        | OverlayMsg::ActivityInputChar(_)
        | OverlayMsg::ActivityInputBackspace
        | OverlayMsg::ActivityInputSubmit
        | OverlayMsg::ActivityInputCancelled => handle_activity_input_overlay(model, msg),

        // === Title Input ===
        OverlayMsg::OpenTitleInput
        | OverlayMsg::TitleInputChar(_)
        | OverlayMsg::TitleInputBackspace
        | OverlayMsg::TitleInputSubmitRequest
        | OverlayMsg::TitleInputSubmitted(_)
        | OverlayMsg::TitleInputCancelled => handle_title_input_overlay(model, msg),

        // === Branch Input ===
        OverlayMsg::OpenBranchInput { .. }
        | OverlayMsg::BranchInputChar(_)
        | OverlayMsg::BranchInputBackspace
        | OverlayMsg::BranchInputSubmitRequest
        | OverlayMsg::BranchInputSubmitted { .. }
        | OverlayMsg::BranchInputCancelled => handle_branch_input_overlay(model, msg),

        // === Settings Overlay ===
        OverlayMsg::OpenSettings
        | OverlayMsg::SettingsEsc
        | OverlayMsg::SettingsNavigate { .. }
        | OverlayMsg::SettingsActivate
        | OverlayMsg::ThemeSelected(_)
        | OverlayMsg::SettingsClosed => handle_settings_overlay(model, msg),

        // === Help Overlay ===
        OverlayMsg::OpenHelp | OverlayMsg::HelpClosed => handle_help_overlay(model, msg),
    }
}

/// Handle priority picker overlay messages.
fn handle_priority_overlay(mut model: Model, msg: OverlayMsg) -> (Model, Vec<Cmd>) {
    match msg {
        OverlayMsg::OpenPriorityPicker {
            ticket_id,
            current_priority,
        } => {
            let cursor = priority_to_cursor(current_priority);
            model.open_overlay(ActiveOverlay::PriorityPicker { ticket_id, cursor });
            (model, vec![])
        }
        OverlayMsg::PriorityPickerNavigate { delta } => {
            if let Some(ActiveOverlay::PriorityPicker { ref mut cursor, .. }) = model.active_overlay
            {
                let count = priority_count();
                if delta > 0 && *cursor < count - 1 {
                    *cursor += 1;
                } else if delta < 0 && *cursor > 0 {
                    *cursor -= 1;
                }
            }
            (model, vec![])
        }
        OverlayMsg::PriorityPickerConfirm => {
            if let Some(ActiveOverlay::PriorityPicker {
                ref ticket_id,
                cursor,
            }) = model.active_overlay
            {
                let priority = cursor_to_priority(cursor);
                let ticket_id = ticket_id.clone();
                model.close_overlay();
                return handle_overlay(
                    model,
                    OverlayMsg::PrioritySelected {
                        ticket_id,
                        priority,
                    },
                );
            }
            (model, vec![])
        }
        OverlayMsg::PriorityPickerQuickSelect { digit } => {
            if let Some(ActiveOverlay::PriorityPicker { ref ticket_id, .. }) = model.active_overlay
            {
                let ticket_id = ticket_id.clone();
                model.close_overlay();
                return handle_overlay(
                    model,
                    OverlayMsg::PrioritySelected {
                        ticket_id,
                        priority: digit,
                    },
                );
            }
            (model, vec![])
        }
        OverlayMsg::PrioritySelected {
            ticket_id,
            priority,
        } => {
            let op = super::msg::TicketOpMsg::SetPriority {
                ticket_id,
                priority,
            };
            super::update::update(model, super::msg::Msg::TicketOp(op))
        }
        OverlayMsg::PriorityCancelled => {
            model.close_overlay();
            (model, vec![])
        }
        _ => (model, vec![]),
    }
}

/// Handle type menu overlay messages.
fn handle_type_overlay(mut model: Model, msg: OverlayMsg) -> (Model, Vec<Cmd>) {
    match msg {
        OverlayMsg::OpenTypeMenu {
            ticket_id,
            current_type,
        } => {
            let cursor = type_to_cursor(current_type);
            model.open_overlay(ActiveOverlay::TypeMenu { ticket_id, cursor });
            (model, vec![])
        }
        OverlayMsg::TypeMenuNavigate { delta } => {
            if let Some(ActiveOverlay::TypeMenu { ref mut cursor, .. }) = model.active_overlay {
                let count = type_count();
                if delta > 0 && *cursor < count - 1 {
                    *cursor += 1;
                } else if delta < 0 && *cursor > 0 {
                    *cursor -= 1;
                }
            }
            (model, vec![])
        }
        OverlayMsg::TypeMenuConfirm => {
            if let Some(ActiveOverlay::TypeMenu {
                ref ticket_id,
                cursor,
            }) = model.active_overlay
            {
                let ticket_type = cursor_to_type(cursor);
                let ticket_id = ticket_id.clone();
                model.close_overlay();
                return handle_overlay(
                    model,
                    OverlayMsg::TypeSelected {
                        ticket_id,
                        ticket_type,
                    },
                );
            }
            (model, vec![])
        }
        OverlayMsg::TypeMenuQuickSelect { index } => {
            if index < type_count()
                && let Some(ActiveOverlay::TypeMenu { ref ticket_id, .. }) = model.active_overlay
            {
                let ticket_id = ticket_id.clone();
                let ticket_type = cursor_to_type(index);
                model.close_overlay();
                return handle_overlay(
                    model,
                    OverlayMsg::TypeSelected {
                        ticket_id,
                        ticket_type,
                    },
                );
            }
            (model, vec![])
        }
        OverlayMsg::TypeSelected {
            ticket_id,
            ticket_type,
        } => {
            let op = super::msg::TicketOpMsg::SetType {
                ticket_id,
                ticket_type,
            };
            super::update::update(model, super::msg::Msg::TicketOp(op))
        }
        OverlayMsg::TypeMenuCancelled => {
            model.close_overlay();
            (model, vec![])
        }
        _ => (model, vec![]),
    }
}

/// Handle goto menu overlay messages.
fn handle_goto_overlay(mut model: Model, msg: OverlayMsg) -> (Model, Vec<Cmd>) {
    match msg {
        OverlayMsg::OpenGotoMenu { targets } => {
            model.open_overlay(ActiveOverlay::GotoMenu { targets, cursor: 0 });
            (model, vec![])
        }
        OverlayMsg::GotoMenuNavigate { delta } => {
            if let Some(ActiveOverlay::GotoMenu {
                ref targets,
                ref mut cursor,
            }) = model.active_overlay
            {
                let count = targets.len();
                if delta > 0 && count > 0 && *cursor < count - 1 {
                    *cursor += 1;
                } else if delta < 0 && *cursor > 0 {
                    *cursor -= 1;
                }
            }
            (model, vec![])
        }
        OverlayMsg::GotoMenuConfirm => {
            if let Some(ActiveOverlay::GotoMenu {
                ref targets,
                cursor,
            }) = model.active_overlay
                && let Some(target) = resolve_goto_target(targets, cursor)
            {
                model.close_overlay();
                return handle_overlay(model, OverlayMsg::GotoSelected(target));
            }
            (model, vec![])
        }
        OverlayMsg::GotoMenuQuickSelect { digit } => {
            if let Some(ActiveOverlay::GotoMenu { ref targets, .. }) = model.active_overlay
                && digit >= 1
                && digit <= targets.len()
                && let Some(target) = resolve_goto_target(targets, digit - 1)
            {
                model.close_overlay();
                return handle_overlay(model, OverlayMsg::GotoSelected(target));
            }
            (model, vec![])
        }
        OverlayMsg::GotoSelected(target) => handle_goto_selected(model, target),
        OverlayMsg::GotoCancelled => {
            model.close_overlay();
            (model, vec![])
        }
        _ => (model, vec![]),
    }
}

/// Handle a selected goto target by navigating to the appropriate page/tab.
fn handle_goto_selected(mut model: Model, target: GotoTarget) -> (Model, Vec<Cmd>) {
    match target.screen.as_str() {
        // Features have no page yet: name the feature.
        "feature" => super::update::update(
            model,
            super::msg::Msg::BannerShow {
                message: format!("Feature {}", target.id),
                variant: super::components::banner::BannerVariant::Success,
            },
        ),
        "ticket" => {
            let page = PageId::TicketDetail {
                ticket_id: target.id,
            };
            let mut nav = std::mem::replace(
                &mut model.navigation_model,
                super::navigation::NavigationModel::initial(),
            );
            let cmds = nav.push(page, &mut model);
            model.navigation_model = nav;
            (model, cmds)
        }
        _ => (model, vec![]),
    }
}

/// Handle view picker overlay messages. Picking a view makes it active and
/// runs its query.
fn handle_view_picker_overlay(mut model: Model, msg: OverlayMsg) -> (Model, Vec<Cmd>) {
    let views = model.ticket_list.views.data().cloned().unwrap_or_default();
    let pick = match msg {
        OverlayMsg::OpenViewPicker => {
            let active = model.ticket_list.active_view.as_ref();
            let cursor = active
                .and_then(|a| views.iter().position(|v| v.id == a.id))
                .unwrap_or(0);
            model.open_overlay(ActiveOverlay::ViewPicker { cursor });
            None
        }
        OverlayMsg::ViewPickerNavigate { delta } => {
            if let Some(ActiveOverlay::ViewPicker { ref mut cursor }) = model.active_overlay {
                if delta > 0 && *cursor + 1 < views.len() {
                    *cursor += 1;
                } else if delta < 0 && *cursor > 0 {
                    *cursor -= 1;
                }
            }
            None
        }
        OverlayMsg::ViewPickerConfirm => match model.active_overlay {
            Some(ActiveOverlay::ViewPicker { cursor }) => Some(cursor),
            _ => None,
        },
        OverlayMsg::ViewPickerQuickSelect { digit } => digit.checked_sub(1),
        OverlayMsg::ViewPickerCancelled => {
            model.close_overlay();
            None
        }
        _ => None,
    };
    match pick.and_then(|i| views.get(i).cloned()) {
        Some(view) => {
            model.close_overlay();
            let cmd = super::pages::tickets_list::select_view(&mut model, view);
            (model, vec![cmd])
        }
        None => (model, vec![]),
    }
}

/// Handle query input overlay messages. Enter runs the typed query.
fn handle_query_input_overlay(mut model: Model, msg: OverlayMsg) -> (Model, Vec<Cmd>) {
    match msg {
        OverlayMsg::OpenQueryInput => {
            let buffer = model.ticket_list.query.clone();
            model.open_overlay(ActiveOverlay::QueryInput { buffer });
            (model, vec![])
        }
        OverlayMsg::QueryInputChar(c) => {
            if let Some(ActiveOverlay::QueryInput { ref mut buffer }) = model.active_overlay {
                buffer.push(c);
            }
            (model, vec![])
        }
        OverlayMsg::QueryInputBackspace => {
            if let Some(ActiveOverlay::QueryInput { ref mut buffer }) = model.active_overlay {
                buffer.pop();
            }
            (model, vec![])
        }
        OverlayMsg::QueryInputSubmit => {
            let Some(ActiveOverlay::QueryInput { ref buffer }) = model.active_overlay else {
                return (model, vec![]);
            };
            let query = buffer.trim().to_string();
            model.close_overlay();
            let cmd = super::pages::tickets_list::run_query(&mut model, query);
            (model, vec![cmd])
        }
        OverlayMsg::QueryInputCancelled => {
            model.close_overlay();
            (model, vec![])
        }
        _ => (model, vec![]),
    }
}

/// Handle force close confirm overlay messages.
fn handle_force_close_overlay(mut model: Model, msg: OverlayMsg) -> (Model, Vec<Cmd>) {
    match msg {
        OverlayMsg::OpenForceCloseConfirm {
            ticket_id,
            open_children,
        } => {
            model.open_overlay(ActiveOverlay::ForceCloseConfirm {
                ticket_id,
                open_children,
            });
            (model, vec![])
        }
        OverlayMsg::ForceCloseConfirmYes => {
            if let Some(ActiveOverlay::ForceCloseConfirm { ref ticket_id, .. }) =
                model.active_overlay
            {
                let ticket_id = ticket_id.clone();
                model.close_overlay();
                return handle_overlay(model, OverlayMsg::ForceCloseConfirmed { ticket_id });
            }
            (model, vec![])
        }
        OverlayMsg::ForceCloseConfirmed { ticket_id } => {
            let op = super::msg::TicketOpMsg::ForceClose { ticket_id };
            super::update::update(model, super::msg::Msg::TicketOp(op))
        }
        OverlayMsg::ForceCloseCancelled => {
            model.close_overlay();
            (model, vec![])
        }
        _ => (model, vec![]),
    }
}

/// Handle create action menu overlay messages.
fn handle_create_action_overlay(mut model: Model, msg: OverlayMsg) -> (Model, Vec<Cmd>) {
    match msg {
        OverlayMsg::OpenCreateActionMenu { pending } => {
            model.open_overlay(ActiveOverlay::CreateActionMenu { pending, cursor: 0 });
            (model, vec![])
        }
        OverlayMsg::CreateActionNavigate { delta } => {
            if let Some(ActiveOverlay::CreateActionMenu { ref mut cursor, .. }) =
                model.active_overlay
            {
                let count = action_count();
                if delta > 0 {
                    *cursor = (*cursor + 1) % count;
                } else if delta < 0 {
                    *cursor = (*cursor + count - 1) % count;
                }
            }
            (model, vec![])
        }
        OverlayMsg::CreateActionConfirm => {
            if let Some(ActiveOverlay::CreateActionMenu {
                cursor,
                ref pending,
            }) = model.active_overlay
                && let Some(action) = action_at(cursor)
            {
                let pending = pending.clone();
                model.close_overlay();
                return handle_create_action(model, action, pending);
            }
            (model, vec![])
        }
        OverlayMsg::CreateActionQuickSelect { index } => {
            if let Some(ActiveOverlay::CreateActionMenu { ref pending, .. }) = model.active_overlay
                && let Some(action) = action_at(index)
            {
                let pending = pending.clone();
                model.close_overlay();
                return handle_create_action(model, action, pending);
            }
            (model, vec![])
        }
        OverlayMsg::CreateActionSelected(action) => {
            // Esc sends Abandon here directly (without going through Confirm).
            // Close the overlay and discard the pending ticket.
            if matches!(action, super::msg::CreateAction::Abandon) {
                model.close_overlay();
            }
            (model, vec![])
        }
        _ => (model, vec![]),
    }
}

/// Handle project picker overlay messages: opening it loads the projects;
/// picking one files the pending ticket there and offers the create menu.
fn handle_project_picker_overlay(mut model: Model, msg: OverlayMsg) -> (Model, Vec<Cmd>) {
    match msg {
        OverlayMsg::OpenProjectPicker { pending } => {
            model.open_overlay(ActiveOverlay::ProjectPicker {
                pending,
                projects: LoadState::Loading,
                cursor: 0,
            });
            (model, vec![Cmd::Fetch(FetchCmd::Projects)])
        }
        OverlayMsg::ProjectPickerNavigate { delta } => {
            if let Some(ActiveOverlay::ProjectPicker {
                ref projects,
                ref mut cursor,
                ..
            }) = model.active_overlay
            {
                let count = projects.data().map_or(0, Vec::len);
                if delta > 0 && *cursor + 1 < count {
                    *cursor += 1;
                } else if delta < 0 && *cursor > 0 {
                    *cursor -= 1;
                }
            }
            (model, vec![])
        }
        OverlayMsg::ProjectPickerConfirm => {
            let Some(ActiveOverlay::ProjectPicker {
                ref pending,
                ref projects,
                cursor,
            }) = model.active_overlay
            else {
                return (model, vec![]);
            };
            let Some(project) = projects.data().and_then(|p| p.get(cursor)).cloned() else {
                return (model, vec![]);
            };
            let mut pending = pending.clone();
            pending.project = project;
            model.close_overlay();
            handle_overlay(model, OverlayMsg::OpenCreateActionMenu { pending })
        }
        OverlayMsg::ProjectPickerCancelled => {
            model.close_overlay();
            (model, vec![])
        }
        _ => (model, vec![]),
    }
}

/// Apply loaded project keys to an open project picker.
pub fn apply_projects(mut model: Model, result: Result<Vec<String>, String>) -> Model {
    if let Some(ActiveOverlay::ProjectPicker {
        ref mut projects, ..
    }) = model.active_overlay
    {
        *projects = match result {
            Ok(keys) => LoadState::Loaded(keys),
            Err(e) => LoadState::Error(e),
        };
    }
    model
}

/// Handle add-activity input messages. Enter adds a non-blank message.
fn handle_activity_input_overlay(mut model: Model, msg: OverlayMsg) -> (Model, Vec<Cmd>) {
    match msg {
        OverlayMsg::OpenActivityInput { ticket_id } => {
            model.open_overlay(ActiveOverlay::ActivityInput {
                ticket_id,
                buffer: String::new(),
            });
            (model, vec![])
        }
        OverlayMsg::ActivityInputChar(c) => {
            if let Some(ActiveOverlay::ActivityInput { ref mut buffer, .. }) = model.active_overlay
            {
                buffer.push(c);
            }
            (model, vec![])
        }
        OverlayMsg::ActivityInputBackspace => {
            if let Some(ActiveOverlay::ActivityInput { ref mut buffer, .. }) = model.active_overlay
            {
                buffer.pop();
            }
            (model, vec![])
        }
        OverlayMsg::ActivityInputSubmit => {
            let Some(ActiveOverlay::ActivityInput {
                ref ticket_id,
                ref buffer,
            }) = model.active_overlay
            else {
                return (model, vec![]);
            };
            let message = buffer.trim().to_string();
            let ticket_id = ticket_id.clone();
            model.close_overlay();
            if message.is_empty() {
                return (model, vec![]);
            }
            let op = super::msg::TicketOpMsg::AddActivity { ticket_id, message };
            super::update::update(model, super::msg::Msg::TicketOp(op))
        }
        OverlayMsg::ActivityInputCancelled => {
            model.close_overlay();
            (model, vec![])
        }
        _ => (model, vec![]),
    }
}

/// Handle title input overlay messages.
///
/// These overlays are no longer used by the create ticket flow (which now uses
/// $EDITOR), but the handlers remain for backward compatibility.
fn handle_title_input_overlay(mut model: Model, msg: OverlayMsg) -> (Model, Vec<Cmd>) {
    match msg {
        OverlayMsg::OpenTitleInput => {
            model.open_overlay(ActiveOverlay::TitleInput {
                buffer: String::new(),
            });
            (model, vec![])
        }
        OverlayMsg::TitleInputChar(c) => {
            if let Some(ActiveOverlay::TitleInput { ref mut buffer }) = model.active_overlay {
                buffer.push(c);
            }
            (model, vec![])
        }
        OverlayMsg::TitleInputBackspace => {
            if let Some(ActiveOverlay::TitleInput { ref mut buffer }) = model.active_overlay {
                buffer.pop();
            }
            (model, vec![])
        }
        OverlayMsg::TitleInputSubmitRequest => {
            if let Some(ActiveOverlay::TitleInput { .. }) = model.active_overlay {
                model.close_overlay();
            }
            (model, vec![])
        }
        OverlayMsg::TitleInputSubmitted(_) => (model, vec![]),
        OverlayMsg::TitleInputCancelled => {
            model.close_overlay();
            (model, vec![])
        }
        _ => (model, vec![]),
    }
}

/// Handle settings overlay messages.
fn handle_settings_overlay(mut model: Model, msg: OverlayMsg) -> (Model, Vec<Cmd>) {
    match msg {
        OverlayMsg::OpenSettings => {
            model.open_overlay(build_settings_state(vec![]));
            (model, vec![])
        }
        OverlayMsg::SettingsEsc => handle_settings_esc(model),
        OverlayMsg::SettingsNavigate { direction } => {
            handle_settings_navigate(&mut model, direction);
            (model, vec![])
        }
        OverlayMsg::SettingsActivate => handle_settings_activate(model),
        OverlayMsg::ThemeSelected(name) => {
            // Apply the theme immediately by setting pending_theme_swap.
            model.pending_theme_swap = Some(name);
            (model, vec![])
        }
        OverlayMsg::SettingsClosed => {
            model.close_overlay();
            (model, vec![])
        }
        _ => (model, vec![]),
    }
}

/// Handle help overlay messages.
/// Handle branch input overlay messages.
///
/// Opens a text input pre-filled with the current branch. On submit, fires
/// a SetBranch ticket operation (empty string clears the branch).
fn handle_branch_input_overlay(mut model: Model, msg: OverlayMsg) -> (Model, Vec<Cmd>) {
    match msg {
        OverlayMsg::OpenBranchInput {
            ticket_id,
            current_branch,
        } => {
            model.open_overlay(ActiveOverlay::BranchInput {
                buffer: current_branch,
                ticket_id,
            });
            (model, vec![])
        }
        OverlayMsg::BranchInputChar(c) => {
            if let Some(ActiveOverlay::BranchInput { ref mut buffer, .. }) = model.active_overlay {
                buffer.push(c);
            }
            (model, vec![])
        }
        OverlayMsg::BranchInputBackspace => {
            if let Some(ActiveOverlay::BranchInput { ref mut buffer, .. }) = model.active_overlay {
                buffer.pop();
            }
            (model, vec![])
        }
        OverlayMsg::BranchInputSubmitRequest => {
            if let Some(ActiveOverlay::BranchInput {
                ref buffer,
                ref ticket_id,
            }) = model.active_overlay
            {
                let ticket_id = ticket_id.clone();
                let branch = buffer.clone();
                model.close_overlay();
                let op = super::msg::TicketOpMsg::SetBranch { ticket_id, branch };
                return super::update::update(model, super::msg::Msg::TicketOp(op));
            }
            (model, vec![])
        }
        OverlayMsg::BranchInputSubmitted { .. } => (model, vec![]),
        OverlayMsg::BranchInputCancelled => {
            model.close_overlay();
            (model, vec![])
        }
        _ => (model, vec![]),
    }
}

fn handle_help_overlay(mut model: Model, msg: OverlayMsg) -> (Model, Vec<Cmd>) {
    match msg {
        OverlayMsg::OpenHelp => {
            model.open_overlay(ActiveOverlay::Help);
            (model, vec![])
        }
        OverlayMsg::HelpClosed => {
            model.close_overlay();
            (model, vec![])
        }
        _ => (model, vec![]),
    }
}

// === Settings helpers ===

fn handle_settings_esc(mut model: Model) -> (Model, Vec<Cmd>) {
    if let Some(ActiveOverlay::Settings { ref mut level, .. }) = model.active_overlay {
        match level {
            SettingsLevel::ThemePicker => {
                *level = SettingsLevel::TopLevel;
                return (model, vec![]);
            }
            SettingsLevel::TopLevel => {
                model.close_overlay();
                return (model, vec![]);
            }
        }
    }
    model.close_overlay();
    (model, vec![])
}

fn handle_settings_navigate(model: &mut Model, direction: super::msg::SettingsDirection) {
    use super::msg::SettingsDirection;

    if let Some(ActiveOverlay::Settings {
        ref level,
        ref mut active_column,
        ref mut column_cursors,
        ref light_themes,
        ref dark_themes,
        ref custom_themes,
        ..
    }) = model.active_overlay
    {
        if *level != SettingsLevel::ThemePicker {
            return;
        }

        match direction {
            SettingsDirection::Left => {
                if *active_column > 0 {
                    *active_column -= 1;
                    let count =
                        column_item_count(*active_column, light_themes, dark_themes, custom_themes);
                    column_cursors[*active_column] =
                        snap_cursor(column_cursors[*active_column], count);
                }
            }
            SettingsDirection::Right => {
                if *active_column < 2 {
                    *active_column += 1;
                    let count =
                        column_item_count(*active_column, light_themes, dark_themes, custom_themes);
                    column_cursors[*active_column] =
                        snap_cursor(column_cursors[*active_column], count);
                }
            }
            SettingsDirection::Down => {
                let count =
                    column_item_count(*active_column, light_themes, dark_themes, custom_themes);
                if count > 0 && column_cursors[*active_column] < count - 1 {
                    column_cursors[*active_column] += 1;
                }
            }
            SettingsDirection::Up => {
                if column_cursors[*active_column] > 0 {
                    column_cursors[*active_column] -= 1;
                }
            }
        }
    }
}

fn column_item_count(col: usize, light: &[String], dark: &[String], custom: &[String]) -> usize {
    match col {
        0 => light.len(),
        1 => dark.len(),
        2 => custom.len(),
        _ => 0,
    }
}

fn handle_settings_activate(mut model: Model) -> (Model, Vec<Cmd>) {
    if let Some(ActiveOverlay::Settings {
        ref mut level,
        active_column,
        column_cursors,
        ref light_themes,
        ref dark_themes,
        ref custom_themes,
        ..
    }) = model.active_overlay
    {
        match level {
            SettingsLevel::TopLevel => {
                *level = SettingsLevel::ThemePicker;
                return (model, vec![]);
            }
            SettingsLevel::ThemePicker => {
                if let Some(name) = selected_theme_name(
                    active_column,
                    column_cursors,
                    light_themes,
                    dark_themes,
                    custom_themes,
                ) {
                    // Don't close the overlay — user can keep browsing themes.
                    return handle_overlay(model, OverlayMsg::ThemeSelected(name));
                }
            }
        }
    }
    (model, vec![])
}

/// Handle a create action selection with the pending ticket data.
///
/// Maps each `CreateAction` variant to the corresponding `TicketOpMsg`.
/// The `Abandon` action is a no-op (the ticket is simply discarded).
fn handle_create_action(
    model: Model,
    action: super::msg::CreateAction,
    pending: super::msg::PendingTicket,
) -> (Model, Vec<Cmd>) {
    use super::msg::{CreateAction, TicketOpMsg};

    let op = match action {
        CreateAction::Create => TicketOpMsg::Create { pending },
        CreateAction::Edit => {
            let content = crate::create_ticket::serialize_pending(&pending);
            return (
                model,
                vec![Cmd::SpawnEditor {
                    parent_id: pending.parent,
                    project: Some(pending.project),
                    content: Some(content),
                }],
            );
        }
        CreateAction::Abandon => return (model, vec![]),
    };

    super::update::update(model, super::msg::Msg::TicketOp(op))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Model;
    use crate::msg::{GotoTarget, OverlayMsg, PendingTicket, SettingsDirection};
    use urukui::api::TicketType;

    #[test]
    fn consumed_is_noop() {
        let model = Model::initial();
        let (new_model, cmds) = handle_overlay(model, OverlayMsg::Consumed);
        assert!(new_model.active_overlay.is_none());
        assert!(cmds.is_empty());
    }

    // === Priority Picker ===

    #[test]
    fn open_priority_picker_sets_state() {
        let model = Model::initial();
        let (new_model, _) = handle_overlay(
            model,
            OverlayMsg::OpenPriorityPicker {
                ticket_id: "ur-abc".into(),
                current_priority: 2,
            },
        );
        assert!(new_model.active_overlay.is_some());
        match &new_model.active_overlay {
            Some(ActiveOverlay::PriorityPicker { ticket_id, cursor }) => {
                assert_eq!(ticket_id, "ur-abc");
                assert_eq!(*cursor, 2);
            }
            _ => panic!("expected PriorityPicker"),
        }
    }

    #[test]
    fn priority_navigate_down() {
        let model = Model::initial();
        let (model, _) = handle_overlay(
            model,
            OverlayMsg::OpenPriorityPicker {
                ticket_id: "ur-abc".into(),
                current_priority: 0,
            },
        );
        let (new_model, _) = handle_overlay(model, OverlayMsg::PriorityPickerNavigate { delta: 1 });
        match &new_model.active_overlay {
            Some(ActiveOverlay::PriorityPicker { cursor, .. }) => assert_eq!(*cursor, 1),
            _ => panic!("expected PriorityPicker"),
        }
    }

    #[test]
    fn priority_navigate_up_no_underflow() {
        let model = Model::initial();
        let (model, _) = handle_overlay(
            model,
            OverlayMsg::OpenPriorityPicker {
                ticket_id: "ur-abc".into(),
                current_priority: 0,
            },
        );
        let (new_model, _) =
            handle_overlay(model, OverlayMsg::PriorityPickerNavigate { delta: -1 });
        match &new_model.active_overlay {
            Some(ActiveOverlay::PriorityPicker { cursor, .. }) => assert_eq!(*cursor, 0),
            _ => panic!("expected PriorityPicker"),
        }
    }

    #[test]
    fn priority_confirm_closes_and_selects() {
        let model = Model::initial();
        let (model, _) = handle_overlay(
            model,
            OverlayMsg::OpenPriorityPicker {
                ticket_id: "ur-abc".into(),
                current_priority: 2,
            },
        );
        let (new_model, _) = handle_overlay(model, OverlayMsg::PriorityPickerConfirm);
        assert!(new_model.active_overlay.is_none());
    }

    #[test]
    fn priority_quick_select_closes() {
        let model = Model::initial();
        let (model, _) = handle_overlay(
            model,
            OverlayMsg::OpenPriorityPicker {
                ticket_id: "ur-abc".into(),
                current_priority: 0,
            },
        );
        let (new_model, _) =
            handle_overlay(model, OverlayMsg::PriorityPickerQuickSelect { digit: 3 });
        assert!(new_model.active_overlay.is_none());
    }

    #[test]
    fn priority_cancelled_closes() {
        let model = Model::initial();
        let (model, _) = handle_overlay(
            model,
            OverlayMsg::OpenPriorityPicker {
                ticket_id: "ur-abc".into(),
                current_priority: 0,
            },
        );
        let (new_model, _) = handle_overlay(model, OverlayMsg::PriorityCancelled);
        assert!(new_model.active_overlay.is_none());
    }

    // === Goto Menu ===

    #[test]
    fn open_goto_menu_sets_state() {
        let targets = vec![GotoTarget {
            label: "Test".into(),
            screen: "test".into(),
            id: "id-1".into(),
        }];
        let model = Model::initial();
        let (new_model, _) = handle_overlay(model, OverlayMsg::OpenGotoMenu { targets });
        assert!(matches!(
            new_model.active_overlay,
            Some(ActiveOverlay::GotoMenu { .. })
        ));
    }

    #[test]
    fn goto_confirm_closes() {
        let targets = vec![GotoTarget {
            label: "Test".into(),
            screen: "test".into(),
            id: "id-1".into(),
        }];
        let model = Model::initial();
        let (model, _) = handle_overlay(model, OverlayMsg::OpenGotoMenu { targets });
        let (new_model, _) = handle_overlay(model, OverlayMsg::GotoMenuConfirm);
        assert!(new_model.active_overlay.is_none());
    }

    #[test]
    fn goto_quick_select_closes() {
        let targets = vec![
            GotoTarget {
                label: "A".into(),
                screen: "a".into(),
                id: "1".into(),
            },
            GotoTarget {
                label: "B".into(),
                screen: "b".into(),
                id: "2".into(),
            },
        ];
        let model = Model::initial();
        let (model, _) = handle_overlay(model, OverlayMsg::OpenGotoMenu { targets });
        let (new_model, _) = handle_overlay(model, OverlayMsg::GotoMenuQuickSelect { digit: 2 });
        assert!(new_model.active_overlay.is_none());
    }

    #[test]
    fn goto_cancelled_closes() {
        let model = Model::initial();
        let (model, _) = handle_overlay(model, OverlayMsg::OpenGotoMenu { targets: vec![] });
        let (new_model, _) = handle_overlay(model, OverlayMsg::GotoCancelled);
        assert!(new_model.active_overlay.is_none());
    }

    // === Force Close Confirm ===

    #[test]
    fn open_force_close_sets_state() {
        let model = Model::initial();
        let (new_model, _) = handle_overlay(
            model,
            OverlayMsg::OpenForceCloseConfirm {
                ticket_id: "ur-abc".into(),
                open_children: 3,
            },
        );
        assert!(matches!(
            new_model.active_overlay,
            Some(ActiveOverlay::ForceCloseConfirm { .. })
        ));
    }

    #[test]
    fn force_close_confirm_yes_closes() {
        let model = Model::initial();
        let (model, _) = handle_overlay(
            model,
            OverlayMsg::OpenForceCloseConfirm {
                ticket_id: "ur-abc".into(),
                open_children: 3,
            },
        );
        let (new_model, _) = handle_overlay(model, OverlayMsg::ForceCloseConfirmYes);
        assert!(new_model.active_overlay.is_none());
    }

    #[test]
    fn force_close_cancelled_closes() {
        let model = Model::initial();
        let (model, _) = handle_overlay(
            model,
            OverlayMsg::OpenForceCloseConfirm {
                ticket_id: "ur-abc".into(),
                open_children: 3,
            },
        );
        let (new_model, _) = handle_overlay(model, OverlayMsg::ForceCloseCancelled);
        assert!(new_model.active_overlay.is_none());
    }

    // === Create Action Menu ===

    #[test]
    fn open_create_action_sets_state() {
        let model = Model::initial();
        let (new_model, _) = handle_overlay(
            model,
            OverlayMsg::OpenCreateActionMenu {
                pending: PendingTicket {
                    project: "ur".into(),
                    title: "Test".into(),
                    ticket_type: TicketType::Task,
                    priority: 2,
                    body: String::new(),
                    parent: None,
                    feature: None,
                    branch: None,
                },
            },
        );
        assert!(matches!(
            new_model.active_overlay,
            Some(ActiveOverlay::CreateActionMenu { .. })
        ));
    }

    #[test]
    fn create_action_navigate_wraps() {
        let model = Model::initial();
        let (model, _) = handle_overlay(
            model,
            OverlayMsg::OpenCreateActionMenu {
                pending: PendingTicket {
                    project: "ur".into(),
                    title: "Test".into(),
                    ticket_type: TicketType::Task,
                    priority: 2,
                    body: String::new(),
                    parent: None,
                    feature: None,
                    branch: None,
                },
            },
        );
        // Navigate up from 0 should wrap to last
        let (new_model, _) = handle_overlay(model, OverlayMsg::CreateActionNavigate { delta: -1 });
        match &new_model.active_overlay {
            Some(ActiveOverlay::CreateActionMenu { cursor, .. }) => {
                assert_eq!(*cursor, action_count() - 1);
            }
            _ => panic!("expected CreateActionMenu"),
        }
    }

    #[test]
    fn create_action_quick_select_closes() {
        let model = Model::initial();
        let (model, _) = handle_overlay(
            model,
            OverlayMsg::OpenCreateActionMenu {
                pending: PendingTicket {
                    project: "ur".into(),
                    title: "Test".into(),
                    ticket_type: TicketType::Task,
                    priority: 2,
                    body: String::new(),
                    parent: None,
                    feature: None,
                    branch: None,
                },
            },
        );
        let (new_model, _) =
            handle_overlay(model, OverlayMsg::CreateActionQuickSelect { index: 0 });
        assert!(new_model.active_overlay.is_none());
    }

    // === Project Input ===

    #[test]
    fn project_picker_loads_projects_then_files_the_pending_ticket() {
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
        let (model, cmds) =
            handle_overlay(Model::initial(), OverlayMsg::OpenProjectPicker { pending });
        assert!(matches!(cmds[0], Cmd::Fetch(FetchCmd::Projects)));
        let model = apply_projects(model, Ok(vec!["a".into(), "b".into()]));
        let (model, _) = handle_overlay(model, OverlayMsg::ProjectPickerNavigate { delta: 1 });
        let (model, _) = handle_overlay(model, OverlayMsg::ProjectPickerConfirm);
        match &model.active_overlay {
            Some(ActiveOverlay::CreateActionMenu { pending, .. }) => {
                assert_eq!(pending.project, "b")
            }
            other => panic!("expected create menu, got {other:?}"),
        }
    }

    #[test]
    fn activity_input_submits_trimmed_message() {
        let (model, _) = handle_overlay(
            Model::initial(),
            OverlayMsg::OpenActivityInput {
                ticket_id: "x-1".into(),
            },
        );
        let mut model = model;
        for c in " hi ".chars() {
            model = handle_overlay(model, OverlayMsg::ActivityInputChar(c)).0;
        }
        let (model, cmds) = handle_overlay(model, OverlayMsg::ActivityInputSubmit);
        assert!(model.active_overlay.is_none());
        assert!(cmds.iter().any(|c| matches!(
            c,
            Cmd::TicketOp { op: crate::msg::TicketOpMsg::AddActivity { ticket_id, message }, .. }
                if ticket_id == "x-1" && message == "hi"
        )));
    }

    #[test]
    fn blank_activity_is_not_sent() {
        let (model, _) = handle_overlay(
            Model::initial(),
            OverlayMsg::OpenActivityInput {
                ticket_id: "x-1".into(),
            },
        );
        let (_, cmds) = handle_overlay(model, OverlayMsg::ActivityInputSubmit);
        assert!(cmds.is_empty());
    }

    // === Settings ===

    #[test]
    fn open_settings_sets_state() {
        let model = Model::initial();
        let (new_model, _) = handle_overlay(model, OverlayMsg::OpenSettings);
        assert!(matches!(
            new_model.active_overlay,
            Some(ActiveOverlay::Settings { .. })
        ));
    }

    #[test]
    fn settings_esc_at_top_level_closes() {
        let model = Model::initial();
        let (model, _) = handle_overlay(model, OverlayMsg::OpenSettings);
        let (new_model, _) = handle_overlay(model, OverlayMsg::SettingsEsc);
        assert!(new_model.active_overlay.is_none());
    }

    #[test]
    fn settings_activate_enters_theme_picker() {
        let model = Model::initial();
        let (model, _) = handle_overlay(model, OverlayMsg::OpenSettings);
        let (new_model, _) = handle_overlay(model, OverlayMsg::SettingsActivate);
        match &new_model.active_overlay {
            Some(ActiveOverlay::Settings { level, .. }) => {
                assert_eq!(*level, SettingsLevel::ThemePicker);
            }
            _ => panic!("expected Settings"),
        }
    }

    #[test]
    fn settings_esc_at_theme_picker_returns_to_top() {
        let model = Model::initial();
        let (model, _) = handle_overlay(model, OverlayMsg::OpenSettings);
        let (model, _) = handle_overlay(model, OverlayMsg::SettingsActivate);
        let (new_model, _) = handle_overlay(model, OverlayMsg::SettingsEsc);
        match &new_model.active_overlay {
            Some(ActiveOverlay::Settings { level, .. }) => {
                assert_eq!(*level, SettingsLevel::TopLevel);
            }
            _ => panic!("expected Settings"),
        }
    }

    #[test]
    fn settings_navigate_in_theme_picker() {
        let model = Model::initial();
        let (model, _) = handle_overlay(model, OverlayMsg::OpenSettings);
        let (model, _) = handle_overlay(model, OverlayMsg::SettingsActivate);
        // Navigate down
        let (model, _) = handle_overlay(
            model,
            OverlayMsg::SettingsNavigate {
                direction: SettingsDirection::Down,
            },
        );
        match &model.active_overlay {
            Some(ActiveOverlay::Settings { column_cursors, .. }) => {
                assert_eq!(column_cursors[0], 1)
            }
            _ => panic!("expected Settings"),
        }
        // Navigate right
        let (new_model, _) = handle_overlay(
            model,
            OverlayMsg::SettingsNavigate {
                direction: SettingsDirection::Right,
            },
        );
        match &new_model.active_overlay {
            Some(ActiveOverlay::Settings { active_column, .. }) => assert_eq!(*active_column, 1),
            _ => panic!("expected Settings"),
        }
    }

    // === Type Menu ===

    #[test]
    fn open_type_menu_sets_state() {
        let model = Model::initial();
        let (new_model, _) = handle_overlay(
            model,
            OverlayMsg::OpenTypeMenu {
                ticket_id: "ur-abc".into(),
                current_type: TicketType::Design,
            },
        );
        assert!(new_model.active_overlay.is_some());
        match &new_model.active_overlay {
            Some(ActiveOverlay::TypeMenu { ticket_id, cursor }) => {
                assert_eq!(ticket_id, "ur-abc");
                assert_eq!(*cursor, 1);
            }
            _ => panic!("expected TypeMenu"),
        }
    }

    #[test]
    fn type_navigate_down() {
        let model = Model::initial();
        let (model, _) = handle_overlay(
            model,
            OverlayMsg::OpenTypeMenu {
                ticket_id: "ur-abc".into(),
                current_type: TicketType::Task,
            },
        );
        let (new_model, _) = handle_overlay(model, OverlayMsg::TypeMenuNavigate { delta: 1 });
        match &new_model.active_overlay {
            Some(ActiveOverlay::TypeMenu { cursor, .. }) => assert_eq!(*cursor, 1),
            _ => panic!("expected TypeMenu"),
        }
    }

    #[test]
    fn type_navigate_up_clamps_at_zero() {
        let model = Model::initial();
        let (model, _) = handle_overlay(
            model,
            OverlayMsg::OpenTypeMenu {
                ticket_id: "ur-abc".into(),
                current_type: TicketType::Task,
            },
        );
        let (new_model, _) = handle_overlay(model, OverlayMsg::TypeMenuNavigate { delta: -1 });
        match &new_model.active_overlay {
            Some(ActiveOverlay::TypeMenu { cursor, .. }) => assert_eq!(*cursor, 0),
            _ => panic!("expected TypeMenu"),
        }
    }

    #[test]
    fn type_confirm_closes_overlay() {
        let model = Model::initial();
        let (model, _) = handle_overlay(
            model,
            OverlayMsg::OpenTypeMenu {
                ticket_id: "ur-abc".into(),
                current_type: TicketType::Task,
            },
        );
        let (new_model, _) = handle_overlay(model, OverlayMsg::TypeMenuConfirm);
        assert!(new_model.active_overlay.is_none());
    }

    #[test]
    fn type_quick_select_closes_overlay() {
        let model = Model::initial();
        let (model, _) = handle_overlay(
            model,
            OverlayMsg::OpenTypeMenu {
                ticket_id: "ur-abc".into(),
                current_type: TicketType::Task,
            },
        );
        let (new_model, _) = handle_overlay(model, OverlayMsg::TypeMenuQuickSelect { index: 1 });
        assert!(new_model.active_overlay.is_none());
    }

    // === open/close overlay state ===

    #[test]
    fn create_action_open_close_sets_and_clears_overlay() {
        let model = Model::initial();
        let (model, _) = handle_overlay(
            model,
            OverlayMsg::OpenCreateActionMenu {
                pending: PendingTicket {
                    project: "ur".into(),
                    title: "Test".into(),
                    ticket_type: TicketType::Task,
                    priority: 2,
                    body: String::new(),
                    parent: None,
                    feature: None,
                    branch: None,
                },
            },
        );
        assert!(matches!(
            model.active_overlay,
            Some(ActiveOverlay::CreateActionMenu { .. })
        ));

        // Abandon path closes the overlay.
        let (model, _) = handle_overlay(
            model,
            OverlayMsg::CreateActionSelected(crate::msg::CreateAction::Abandon),
        );
        assert!(model.active_overlay.is_none());
    }

    #[test]
    fn settings_open_close_sets_and_clears_overlay() {
        let model = Model::initial();
        let (model, _) = handle_overlay(model, OverlayMsg::OpenSettings);
        assert!(matches!(
            model.active_overlay,
            Some(ActiveOverlay::Settings { .. })
        ));

        let (model, _) = handle_overlay(model, OverlayMsg::SettingsClosed);
        assert!(model.active_overlay.is_none());
    }

    #[test]
    fn type_cancel_closes_overlay() {
        let model = Model::initial();
        let (model, _) = handle_overlay(
            model,
            OverlayMsg::OpenTypeMenu {
                ticket_id: "ur-abc".into(),
                current_type: TicketType::Task,
            },
        );
        let (new_model, _) = handle_overlay(model, OverlayMsg::TypeMenuCancelled);
        assert!(new_model.active_overlay.is_none());
    }
}
