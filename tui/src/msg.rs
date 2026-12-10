use std::collections::BTreeMap;

use crossterm::event::KeyEvent;
use ur_rpc::proto::ticket::{ActivityEntry, GetTicketResponse};
use urukui::api::{TicketListItem, View};

use super::components::banner::BannerVariant;
use super::navigation::{PageId, TabId};

/// Result type for a ticket detail fetch.
pub type DetailLoadResult = Result<GetTicketResponse, String>;

/// Messages that drive the TEA update loop.
///
/// Every state change flows through a `Msg`. The update function pattern-matches
/// on these variants to produce a new `Model` and optional `Cmd`s.
#[derive(Debug, Clone)]
pub enum Msg {
    /// A keyboard event from the terminal.
    KeyPressed(KeyEvent),
    /// Periodic tick for UI housekeeping (e.g. cursor blink, status refresh).
    Tick,
    /// The user requested to quit (Ctrl+C or q).
    Quit,
    /// Asynchronous data fetched from the server arrived.
    Data(Box<DataMsg>),
    /// Navigation messages for tab switching and page stack manipulation.
    Nav(NavMsg),
    /// A batch of UI events received from the server's event stream.
    /// Each item describes an entity that changed (e.g. a ticket).
    UiEvent(Vec<UiEventItem>),
    /// Show a banner notification with the given message and variant.
    BannerShow {
        message: String,
        variant: BannerVariant,
    },
    /// Dismiss the currently active banner.
    BannerDismiss,
    /// Show a status message in the header area.
    StatusShow(String),
    /// Clear the current status message.
    StatusClear,
    /// Overlay messages for modal overlays.
    Overlay(OverlayMsg),
    /// A ticket operation request (user action → Cmd + status message).
    TicketOp(TicketOpMsg),
    /// A ticket operation result (gRPC completed → banner).
    TicketOpResult(TicketOpResultMsg),
}

/// Messages produced by overlay components.
#[derive(Debug, Clone)]
pub enum OverlayMsg {
    /// A key was captured by a modal overlay but has no meaningful action.
    /// The overlay stays open; this is a no-op for the update function.
    Consumed,
    /// Open the priority picker overlay for the given ticket, starting at
    /// the ticket's current priority.
    OpenPriorityPicker {
        ticket_id: String,
        current_priority: i64,
    },
    /// The user selected a priority in the picker.
    PrioritySelected { ticket_id: String, priority: i64 },
    /// Navigate the priority picker cursor by delta (+1 down, -1 up).
    PriorityPickerNavigate { delta: i32 },
    /// Confirm the currently highlighted priority.
    PriorityPickerConfirm,
    /// Quick-select a priority by digit (0-4).
    PriorityPickerQuickSelect { digit: i64 },
    /// The user cancelled the priority picker.
    PriorityCancelled,

    /// Open the type menu overlay for the given ticket, starting at
    /// the ticket's current type.
    OpenTypeMenu {
        ticket_id: String,
        current_type: String,
    },
    /// The user selected a type in the menu.
    TypeSelected {
        ticket_id: String,
        ticket_type: String,
    },
    /// Navigate the type menu cursor by delta (+1 down, -1 up).
    TypeMenuNavigate { delta: i32 },
    /// Confirm the currently highlighted type.
    TypeMenuConfirm,
    /// Quick-select a type by index (0 or 1).
    TypeMenuQuickSelect { index: usize },
    /// The user cancelled the type menu.
    TypeMenuCancelled,

    /// Open the goto menu overlay with the given targets.
    OpenGotoMenu { targets: Vec<GotoTarget> },
    /// Navigate the goto menu cursor.
    GotoMenuNavigate { delta: i32 },
    /// Confirm the currently highlighted goto target.
    GotoMenuConfirm,
    /// Quick-select a goto target by digit key.
    GotoMenuQuickSelect { digit: usize },
    /// The user selected a goto target.
    GotoSelected(GotoTarget),
    /// The user cancelled the goto menu.
    GotoCancelled,

    /// Open the saved-view picker.
    OpenViewPicker,
    /// Navigate the view picker cursor.
    ViewPickerNavigate { delta: i32 },
    /// Pick the highlighted view.
    ViewPickerConfirm,
    /// Pick a view by digit key (1-indexed).
    ViewPickerQuickSelect { digit: usize },
    /// The user cancelled the view picker.
    ViewPickerCancelled,

    /// Open the query input prefilled with the working query.
    OpenQueryInput,
    /// A character was typed into the query input.
    QueryInputChar(char),
    /// Backspace in the query input.
    QueryInputBackspace,
    /// Enter in the query input: run the query.
    QueryInputSubmit,
    /// The user cancelled the query input.
    QueryInputCancelled,

    /// Open the force-close confirmation overlay.
    OpenForceCloseConfirm {
        ticket_id: String,
        open_children: i32,
    },
    /// The user pressed y/1 to confirm force close (internal, resolves to ForceCloseConfirmed).
    ForceCloseConfirmYes,
    /// The user confirmed the force close.
    ForceCloseConfirmed { ticket_id: String },
    /// The user cancelled the force close.
    ForceCloseCancelled,

    /// Open the create action menu overlay.
    OpenCreateActionMenu { pending: PendingTicket },
    /// Navigate the create action menu cursor.
    CreateActionNavigate { delta: i32 },
    /// Confirm the currently highlighted create action.
    CreateActionConfirm,
    /// Quick-select a create action by digit key (1-3).
    CreateActionQuickSelect { index: usize },
    /// The user selected a create action.
    CreateActionSelected(CreateAction),

    /// Open the project input overlay.
    OpenProjectInput,
    /// A character was typed into the project input.
    ProjectInputChar(char),
    /// Backspace in the project input.
    ProjectInputBackspace,
    /// The user pressed Enter in the project input (resolved by update to ProjectInputSubmitted).
    ProjectInputSubmitRequest,
    /// The user submitted project input text.
    ProjectInputSubmitted(String),
    /// The user cancelled project input.
    ProjectInputCancelled,

    /// Open the branch input overlay for a specific ticket, pre-filled with current branch.
    OpenBranchInput {
        ticket_id: String,
        current_branch: String,
    },
    /// A character was typed into the branch input.
    BranchInputChar(char),
    /// Backspace in the branch input.
    BranchInputBackspace,
    /// The user pressed Enter in the branch input (resolved by update to BranchInputSubmitted).
    BranchInputSubmitRequest,
    /// The user submitted branch input text.
    BranchInputSubmitted { ticket_id: String, branch: String },
    /// The user cancelled branch input.
    BranchInputCancelled,

    /// Open the title input overlay.
    OpenTitleInput,
    /// A character was typed into the title input.
    TitleInputChar(char),
    /// Backspace in the title input.
    TitleInputBackspace,
    /// The user pressed Enter in the title input (resolved by update to TitleInputSubmitted).
    TitleInputSubmitRequest,
    /// The user submitted title input text.
    TitleInputSubmitted(String),
    /// The user cancelled title input.
    TitleInputCancelled,

    /// Open the help (commands) overlay.
    OpenHelp,
    /// The help overlay was closed.
    HelpClosed,

    /// Open the settings overlay.
    OpenSettings { custom_theme_names: Vec<String> },
    /// Esc was pressed in the settings overlay (back or close depending on level).
    SettingsEsc,
    /// Navigate within the settings overlay.
    SettingsNavigate { direction: SettingsDirection },
    /// Activate the current settings item.
    SettingsActivate,
    /// The user selected a theme in settings.
    ThemeSelected(String),
    /// The settings overlay was closed.
    SettingsClosed,
}

/// A target that the user can navigate to via the goto menu.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GotoTarget {
    /// Display label shown in the menu (e.g., "Parent").
    pub label: String,
    /// The screen name to navigate to (e.g., "ticket").
    pub screen: String,
    /// The entity ID to navigate to.
    pub id: String,
}

/// The actions available after editing a ticket.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CreateAction {
    Create,
    Edit,
    Abandon,
}

/// Direction for navigating within the settings overlay.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SettingsDirection {
    Up,
    Down,
    Left,
    Right,
}

/// Summary of a ticket pending creation.
#[derive(Debug, Clone)]
pub struct PendingTicket {
    pub project: String,
    pub title: String,
    pub ticket_type: String,
    pub priority: i64,
    pub body: String,
    /// Optional parent ticket ID for child ticket creation.
    pub parent_id: Option<String>,
    /// Optional branch override. `None` means no branch override (server default).
    pub branch: Option<String>,
    /// Arbitrary metadata key-value pairs (e.g. `ref`).
    pub meta: BTreeMap<String, String>,
}

/// A single UI event received from the server's event stream.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct UiEventItem {
    /// The entity type (e.g. "ticket").
    pub entity_type: String,
    /// The entity identifier (e.g. ticket ID).
    pub entity_id: String,
}

/// Navigation messages for controlling tabs and page stacks.
#[derive(Debug, Clone)]
pub enum NavMsg {
    /// Switch to a specific tab. If already on that tab, pop to root.
    TabSwitch(TabId),
    /// Cycle to the next tab in display order.
    TabNext,
    /// Push a new page onto the active tab's stack.
    Push(PageId),
    /// Pop the current page from the active tab's stack.
    Pop,
    /// Navigate directly to a specific page (push if not already current).
    Goto(PageId),

    // ── Ticket table messages (shared across ticket list and detail) ──
    /// Navigate within the ticket table by delta (+1 down, -1 up).
    TicketTableNavigate { delta: i32 },
    /// Page right in the ticket table.
    TicketTablePageRight,
    /// Page left in the ticket table.
    TicketTablePageLeft,
    /// Select the currently highlighted ticket in the table.
    TicketTableSelect,
    /// Refresh the ticket list data.
    TicketListRefresh,
    /// Open the priority picker for the selected ticket in the list.
    TicketListPriority,
    /// Open the type menu for the selected ticket in the list.
    TicketListType,
    /// Close the selected ticket in the list.
    TicketListClose,
    /// Re-open the selected ticket in the list.
    TicketListOpen,
    /// Open the goto menu for the selected ticket.
    TicketListGoto,
    /// Create a new ticket (opens the create ticket flow).
    TicketListCreate,
    /// Edit the highlighted ticket in $EDITOR.
    TicketListEdit,
    /// Open the saved-view picker.
    TicketListPickView,
    /// Open the query input, prefilled with the working query.
    TicketListEditQuery,

    // ── Ticket detail page messages ────────────────────────────────
    /// Navigate within the ticket detail children table by delta (+1 down, -1 up).
    TicketDetailNavigate { delta: i32 },
    /// Page right in the ticket detail children table.
    TicketDetailPageRight,
    /// Page left in the ticket detail children table.
    TicketDetailPageLeft,
    /// Select the currently highlighted child in the detail children table.
    TicketDetailSelect,
    /// Refresh the ticket detail data.
    TicketDetailRefresh,
    /// Open the priority picker for the selected child in the detail.
    TicketDetailPriority,
    /// Open the type menu for the selected child in the detail.
    TicketDetailType,
    /// Close the selected child in the detail.
    TicketDetailClose,
    /// Reopen the selected child in the detail.
    TicketDetailOpen,
    /// Open the goto menu for the selected child.
    TicketDetailGoto,
    /// Toggle show/hide closed children filter.
    TicketDetailToggleClosed,
    /// Open the description (body) of the parent ticket.
    TicketDetailOpenDescription,
    /// Open the activities page for the parent ticket.
    TicketDetailOpenActivities,
    /// Create a child ticket under the parent.
    TicketDetailCreateChild,
    /// Edit the parent ticket in $EDITOR.
    TicketDetailEdit,
    /// Set the branch on the selected child ticket.
    TicketDetailBranch,

    // ── Ticket activities page messages ──────────────────────────────
    /// Navigate within the activities table by delta (+1 down, -1 up).
    ActivitiesNavigate { delta: i32 },
    /// Page right in the activities table.
    ActivitiesPageRight,
    /// Page left in the activities table.
    ActivitiesPageLeft,
    /// Cycle the author filter in the activities page.
    ActivitiesCycleFilter,
    /// Refresh the activities page data.
    ActivitiesRefresh,

    // ── Ticket body page messages ────────────────────────────────────
    /// Scroll the body page down by one line.
    BodyScrollDown,
    /// Scroll the body page up by one line.
    BodyScrollUp,
    /// Page down in the body page.
    BodyPageDown,
    /// Page up in the body page.
    BodyPageUp,
}

/// Which table a ticket query fills.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum QueryTarget {
    /// The Tickets tab's list.
    List,
    /// The children table on a ticket's detail page.
    Children { ticket_id: String },
}

/// One page of query results: the rows and how many match in all.
pub type QueryPage = (Vec<TicketListItem>, u32);

/// Messages carrying data fetched asynchronously from the server.
///
/// Each variant corresponds to a `FetchCmd` and carries either the
/// successfully loaded data or an error string.
#[derive(Debug, Clone)]
#[allow(clippy::enum_variant_names)]
pub enum DataMsg {
    /// Saved views fetched, in rank order.
    ViewsLoaded(Result<Vec<View>, String>),
    /// One page of a ticket query for `target`, sent as `q` from `offset`.
    TicketsQueried {
        target: QueryTarget,
        q: String,
        offset: u32,
        result: Result<QueryPage, String>,
    },
    /// Ticket detail fetched.
    DetailLoaded(Box<DetailLoadResult>),
    /// Activities for a specific ticket fetched.
    ActivitiesLoaded {
        ticket_id: String,
        result: Result<Vec<ActivityEntry>, String>,
    },
}

/// Ticket operation request messages. Each variant carries the parameters needed
/// to initiate the operation. The update function returns a `Cmd::TicketOp` and
/// sets a status message while the operation is in flight.
#[derive(Debug, Clone)]
pub enum TicketOpMsg {
    /// Close a ticket by setting its status to "closed".
    Close { ticket_id: String },
    /// Force-close a ticket and all its open children.
    ForceClose { ticket_id: String },
    /// Set a ticket's priority.
    SetPriority { ticket_id: String, priority: i64 },
    /// Set a ticket's type.
    SetType {
        ticket_id: String,
        ticket_type: String,
    },
    /// Create a new ticket from a pending ticket template.
    Create { pending: PendingTicket },
    /// Open (reopen) a ticket by setting its status to "open".
    Open { ticket_id: String },
    /// Set a ticket's branch. Empty string clears the branch.
    SetBranch { ticket_id: String, branch: String },
    /// Update a ticket's editable fields (title, priority, body, project, type, branch).
    UpdateFields {
        ticket_id: String,
        project: String,
        title: String,
        ticket_type: String,
        priority: i64,
        body: String,
        /// Optional branch override. `Some(value)` sets the branch (or `None` clears
        /// it via the server's branch field semantics). When the editor caller
        /// supplies `None`, the server treats it as no change.
        branch: Option<String>,
        /// Metadata keys to set (key-value pairs). Applied after the field update.
        meta_set: Vec<(String, String)>,
        /// Metadata keys to delete. Applied after the field update.
        meta_delete: Vec<String>,
    },
}

/// Ticket operation result messages. Each variant carries the outcome of a
/// completed gRPC call. The update function clears the status and shows a banner.
#[derive(Debug, Clone)]
pub enum TicketOpResultMsg {
    /// Close completed.
    Closed { result: Result<String, String> },
    /// Force-close completed.
    ForceClosed { result: Result<String, String> },
    /// Priority set completed.
    PrioritySet { result: Result<String, String> },
    /// Type set completed.
    TypeSet { result: Result<String, String> },
    /// Ticket created. On error, the PendingTicket is preserved for retry.
    Created {
        result: Result<String, String>,
        pending: Option<PendingTicket>,
    },
    /// Open/reopen completed.
    Opened { result: Result<String, String> },
    /// Branch set completed.
    BranchSet { result: Result<String, String> },
    /// Ticket fields updated.
    Updated { result: Result<String, String> },
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn msg_is_debug() {
        let msg = Msg::Quit;
        let _ = format!("{msg:?}");
    }

    #[test]
    fn msg_is_clone() {
        let msg = Msg::Quit;
        let _ = msg.clone();
    }

    #[test]
    fn data_msg_is_debug() {
        let msg = DataMsg::ViewsLoaded(Ok(vec![]));
        let _ = format!("{msg:?}");
    }

    #[test]
    fn nav_msg_is_debug() {
        let msg = NavMsg::TabSwitch(TabId::Tickets);
        let _ = format!("{msg:?}");
    }

    #[test]
    fn nav_msg_is_clone() {
        let msg = NavMsg::Pop;
        let _ = msg.clone();
    }

    #[test]
    fn msg_nav_variant() {
        let msg = Msg::Nav(NavMsg::Push(PageId::TicketList));
        let _ = format!("{msg:?}");
    }

    #[test]
    fn ui_event_item_is_debug_clone() {
        let item = UiEventItem {
            entity_type: "ticket".to_string(),
            entity_id: "ur-abc".to_string(),
        };
        let _ = format!("{item:?}");
        let _ = item.clone();
    }

    #[test]
    fn msg_ui_event_variant() {
        let msg = Msg::UiEvent(vec![UiEventItem {
            entity_type: "ticket".to_string(),
            entity_id: "ur-xyz".to_string(),
        }]);
        let _ = format!("{msg:?}");
    }
}
