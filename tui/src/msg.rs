use crate::draft::Draft;
use crossterm::event::KeyEvent;
use urukui::api::{
    Activity, ChangeKind, Feature, PlanStatus, QueueItem, QueueName, Rank, Roadmap, Ticket,
    TicketDetail, TicketListItem, TicketType, UiSettings, UpdateTicket, View,
};
use urukui::client::ClientError;

use super::components::banner::BannerVariant;
use super::model::{InputPurpose, LiveStatus};
use super::navigation::{PageId, TabId};
use super::plan::{PlanKind, PlanNav};

/// Result type for a ticket detail fetch.
pub type DetailLoadResult = Result<Box<TicketDetail>, String>;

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
    /// The terminal was resized; the redraw that follows remeasures tables.
    Resized,
    /// The view measured `target`'s ticket table at `rows` rows, not its
    /// page size.
    TableRows { target: QueryTarget, rows: usize },
    /// Asynchronous data fetched from the server arrived.
    Data(Box<DataMsg>),
    /// Navigation messages for tab switching and page stack manipulation.
    Nav(NavMsg),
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
    /// A ticket operation result (call completed → banner, rollback on error).
    TicketOpResult(Box<TicketOpResult>),
    /// A feature or roadmap operation request (applied at once, then sent).
    PlanOp(PlanOpMsg),
    /// A feature or roadmap operation result (rollback on error).
    PlanOpResult(Box<PlanOpResult>),
    /// The server says something changed (`Reset`: refetch everything, as
    /// after a reconnect). Merged over a short window, then refetched.
    Changed { kind: ChangeKind, ids: Vec<String> },
    /// The coalescing window closed: refetch what the changes touched.
    ChangesDue,
    /// The event stream connected or dropped.
    Live(LiveStatus),
    /// A theme save finished; `previous` is the setting to restore on error.
    ThemeSaved {
        theme: Option<String>,
        previous: Option<String>,
        result: Result<UiSettings, String>,
    },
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
        current_priority: u8,
    },
    /// The user selected a priority in the picker.
    PrioritySelected { ticket_id: String, priority: u8 },
    /// Navigate the priority picker cursor by delta (+1 down, -1 up).
    PriorityPickerNavigate { delta: i32 },
    /// Confirm the currently highlighted priority.
    PriorityPickerConfirm,
    /// Quick-select a priority by digit (0-4).
    PriorityPickerQuickSelect { digit: u8 },
    /// The user cancelled the priority picker.
    PriorityCancelled,

    /// Open the type menu overlay for the given ticket, starting at
    /// the ticket's current type.
    OpenTypeMenu {
        ticket_id: String,
        current_type: TicketType,
    },
    /// The user selected a type in the menu.
    TypeSelected {
        ticket_id: String,
        ticket_type: TicketType,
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

    /// Open a text input for `purpose`, prefilled with `buffer`.
    OpenTextInput {
        purpose: InputPurpose,
        buffer: String,
    },
    /// A character was typed into the text input.
    TextInputChar(char),
    /// Backspace in the text input.
    TextInputBackspace,
    /// Enter in the text input: act on the text for its purpose.
    TextInputSubmit,
    /// The user cancelled the text input.
    TextInputCancelled,

    /// Open the force-close confirmation overlay.
    OpenForceCloseConfirm {
        ticket_id: String,
        /// Open children, when known (0: unknown).
        open_children: u32,
    },
    /// The user pressed y/1 to confirm force close (internal, resolves to ForceCloseConfirmed).
    ForceCloseConfirmYes,
    /// The user confirmed the force close.
    ForceCloseConfirmed { ticket_id: String },
    /// The user cancelled the force close.
    ForceCloseCancelled,

    /// Open the create/edit action menu on a draft.
    OpenCreateActionMenu { draft: Draft },
    /// A draft could not be sent (bad front matter or refused by the server):
    /// show the reason and reopen the action menu on its text.
    DraftRejected { draft: Draft, error: String },
    /// Navigate the create action menu cursor.
    CreateActionNavigate { delta: i32 },
    /// Confirm the currently highlighted create action.
    CreateActionConfirm,
    /// Quick-select a create action by digit key (1-3).
    CreateActionQuickSelect { index: usize },
    /// The user selected a create action.
    CreateActionSelected(CreateAction),

    /// Ask which project a pending ticket goes in (its frontmatter named none).
    OpenProjectPicker { pending: PendingTicket },
    /// Open the project picker to scope the ticket list.
    OpenScopePicker,
    /// Navigate the project picker cursor.
    ProjectPickerNavigate { delta: i32 },
    /// A printable key typed into the project picker's filter.
    ProjectPickerFilter(char),
    /// Backspace in the project picker's filter.
    ProjectPickerBackspace,
    /// Pick the highlighted project.
    ProjectPickerConfirm,
    /// The user cancelled the project picker (the pending ticket is dropped).
    ProjectPickerCancelled,

    /// Open the help (commands) overlay.
    OpenHelp,
    /// The help overlay was closed.
    HelpClosed,

    /// Open the settings overlay (the theme picker) on the current theme.
    OpenSettings,
    /// Close the settings overlay.
    SettingsClosed,
    /// Navigate within the settings overlay.
    SettingsNavigate { direction: SettingsDirection },
    /// Apply the highlighted theme.
    SettingsActivate,
    /// The user picked a theme; `None` follows the OS.
    ThemeSelected(Option<String>),

    /// Open the status picker for a feature or roadmap at its current status.
    OpenStatusPicker {
        kind: PlanKind,
        id: String,
        current: PlanStatus,
    },
    /// Move the status picker cursor.
    StatusPickerNavigate { delta: i32 },
    /// Pick the highlighted status.
    StatusPickerConfirm,
    /// Pick a status by digit key (1-indexed).
    StatusPickerQuickSelect { digit: usize },
    /// The user cancelled the status picker.
    StatusPickerCancelled,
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

/// A ticket written in `$EDITOR`, pending creation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingTicket {
    /// Project key; empty until resolved (frontmatter, parent, cwd or picker).
    pub project: String,
    pub title: String,
    pub ticket_type: TicketType,
    pub priority: u8,
    pub body: String,
    /// Parent ticket ID for child ticket creation.
    pub parent: Option<String>,
    /// Feature ID (`mcraft-F3`, general `F-93`).
    pub feature: Option<String>,
    pub branch: Option<String>,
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
    /// Mark the selected ticket in the list in review.
    TicketListReview,
    /// Mark the selected ticket in the list to verify.
    TicketListToVerify,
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
    /// Open the project picker for the list's scope.
    TicketListPickProject,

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
    /// Mark the selected child in the detail in review.
    TicketDetailReview,
    /// Mark the selected child in the detail to verify.
    TicketDetailToVerify,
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
    /// Add an activity to the ticket on the detail page.
    TicketDetailAddActivity,
    /// Move the selected child up (-1) or down (+1) in rank order.
    TicketDetailRank { delta: i32 },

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

    /// A key on a feature or roadmap page, handled by the current page.
    Plan(PlanNav),
    /// A key on the Queue page.
    Queue(crate::pages::queue_list::QueueNav),
}

/// Which table a ticket query fills.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum QueryTarget {
    /// The Tickets tab's list.
    List,
    /// The children table on a ticket's detail page.
    Children { ticket_id: String },
    /// The ticket table on a feature's detail page.
    Feature { feature_id: String },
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
    DetailLoaded(DetailLoadResult),
    /// Activities for a specific ticket fetched.
    ActivitiesLoaded {
        ticket_id: String,
        result: Result<Vec<Activity>, String>,
    },
    /// A ticket fetched to open in `$EDITOR`.
    EditLoaded(Result<Box<TicketDetail>, String>),
    /// The project containing the working directory (`None`: no project).
    CwdResolved(Result<Option<String>, String>),
    /// Project keys for the project picker.
    ProjectsLoaded(Result<Vec<crate::model::ProjectChoice>, String>),
    /// Features in rank order: all, or one roadmap's.
    FeaturesLoaded {
        roadmap: Option<String>,
        result: Result<Vec<Feature>, String>,
    },
    /// Roadmaps in rank order: all, or one roadmap's children.
    RoadmapsLoaded {
        parent: Option<String>,
        result: Result<Vec<Roadmap>, String>,
    },
    /// One roadmap, for its detail page.
    RoadmapLoaded {
        id: String,
        result: Result<Roadmap, String>,
    },
    /// One feature, for its detail page.
    FeatureLoaded {
        id: String,
        result: Result<Feature, String>,
    },
    /// The queues that have items.
    QueuesLoaded(Result<Vec<QueueName>, String>),
    /// A queue's items, in order.
    QueueItemsLoaded {
        name: String,
        result: Result<Vec<QueueItem>, String>,
    },
    /// A queue change finished.
    QueueOpDone(Result<(), String>),
    /// The settings shared with the web UI.
    SettingsLoaded(Result<UiSettings, String>),
}

/// Ticket operation request messages. Each variant carries the parameters needed
/// to initiate the operation. The update function applies the change to the
/// model at once (optimistically), returns a `Cmd::TicketOp`, and sets a
/// status message while the call is in flight.
#[derive(Debug, Clone)]
pub enum TicketOpMsg {
    /// Close a ticket; the server refuses when it has open children.
    Close {
        ticket_id: String,
    },
    /// Close a ticket that has open children (`force: true`).
    ForceClose {
        ticket_id: String,
    },
    /// Reopen a ticket.
    Open {
        ticket_id: String,
    },
    /// Mark a ticket in review (PR up, waiting on CI or merge).
    Review {
        ticket_id: String,
    },
    /// Mark a ticket to verify (work done, waiting on a human check).
    ToVerify {
        ticket_id: String,
    },
    SetPriority {
        ticket_id: String,
        priority: u8,
    },
    SetType {
        ticket_id: String,
        ticket_type: TicketType,
    },
    /// Set a ticket's branch; an empty string clears it.
    SetBranch {
        ticket_id: String,
        branch: String,
    },
    /// Create a ticket from the editor.
    Create {
        pending: PendingTicket,
    },
    /// Apply the fields changed in the editor.
    UpdateFields {
        ticket_id: String,
        update: Box<UpdateTicket>,
        /// The editor text, reopened if the server refuses the update.
        draft: Box<Draft>,
    },
    AddActivity {
        ticket_id: String,
        message: String,
    },
    /// Move a ticket directly before or after a sibling.
    Rank {
        ticket_id: String,
        rank: Rank,
    },
}

/// How to undo an optimistic change when its call fails.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Rollback {
    /// Put this copy of the ticket back wherever it is shown.
    Ticket(Box<Ticket>),
    /// Swap these two rows of the children table back.
    Swap { a: String, b: String },
}

/// A feature or roadmap operation. Update applies it to the model at once
/// and returns a `Cmd::PlanOp` carrying how to undo it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PlanOpMsg {
    SetStatus {
        kind: PlanKind,
        id: String,
        status: PlanStatus,
    },
    /// Move an item directly before or after a sibling.
    Rank {
        kind: PlanKind,
        id: String,
        rank: Rank,
    },
}

/// How to undo an optimistic plan change when its call fails.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PlanRollback {
    /// Put this status back on every copy of the item.
    Status {
        kind: PlanKind,
        id: String,
        status: PlanStatus,
    },
    /// Put the reordered list back in this order, selecting `id`.
    Order {
        kind: PlanKind,
        id: String,
        order: Vec<String>,
    },
}

/// The outcome of a plan operation.
#[derive(Debug, Clone)]
pub struct PlanOpResult {
    /// Success, or the client's error.
    pub result: Result<(), ClientError>,
    pub rollback: Option<PlanRollback>,
}

/// The outcome of a ticket operation.
#[derive(Debug, Clone)]
pub struct TicketOpResult {
    pub op: TicketOpMsg,
    /// The success message to show (`None`: silent), or the client's error.
    pub result: Result<Option<String>, ClientError>,
    /// Undoes the optimistic change on error.
    pub rollback: Option<Rollback>,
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
}
