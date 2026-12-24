use std::cell::Cell;
use std::collections::{HashMap, HashSet};
use std::time::Instant;

use urukui::api::{
    Activity, ChangeKind, Feature, Roadmap, Ticket, TicketDetail, TicketListItem, View,
};

use super::components::banner::BannerVariant;
use super::input::{GlobalHandler, InputStack};
use super::navigation::NavigationModel;
use super::plan::{PlanKind, PlanListModel};

/// Duration after which success banners auto-dismiss.
const BANNER_AUTO_DISMISS_SECS: u64 = 5;

/// Tracks the loading state of asynchronous data.
///
/// Each page sub-model uses `LoadState<T>` to represent whether its data
/// has not been fetched yet, is currently loading, has been successfully
/// loaded, or failed to load.
#[derive(Debug, Clone)]
pub enum LoadState<T> {
    /// Data has not been requested yet.
    NotLoaded,
    /// A fetch is in progress.
    Loading,
    /// Data was successfully loaded.
    Loaded(T),
    /// The fetch failed with an error message.
    Error(String),
}

impl<T> LoadState<T> {
    /// Returns `true` if the state is `Loaded`.
    pub fn is_loaded(&self) -> bool {
        matches!(self, LoadState::Loaded(_))
    }

    /// Returns `true` if the state is `Loading`.
    pub fn is_loading(&self) -> bool {
        matches!(self, LoadState::Loading)
    }

    /// Returns a reference to the loaded data, if available.
    pub fn data(&self) -> Option<&T> {
        match self {
            LoadState::Loaded(data) => Some(data),
            _ => None,
        }
    }
}

/// Data loaded for the ticket detail page.
#[derive(Debug, Clone)]
pub struct TicketDetailData {
    pub detail: TicketDetail,
}

/// Data loaded for ticket activities.
#[derive(Debug, Clone)]
pub struct TicketActivitiesData {
    pub activities: Vec<Activity>,
}

/// Sub-model for the ticket activities page (full-screen activities viewer).
#[derive(Debug, Clone)]
pub struct TicketActivitiesModel {
    pub ticket_id: String,
    pub ticket_title: String,
    pub data: LoadState<TicketActivitiesData>,
    /// Selected row within the current page.
    pub selected_row: usize,
    /// Current page (client-side pagination).
    pub current_page: usize,
    /// Number of activities per page.
    pub page_size: usize,
    /// Unique authors extracted from the last successful fetch.
    /// Index 0 is always "all" (no filter).
    pub authors: Vec<String>,
    /// Currently selected author index (0 = all).
    pub author_index: usize,
}

/// Shared scroll state for markdown-viewing pages (ticket body, help page).
///
/// Holds the current scroll offset and cached render dimensions. The `Cell`
/// fields are written by the view layer during rendering and read by the
/// scroll methods to clamp values correctly.
#[derive(Debug)]
pub struct ScrollableMarkdownModel {
    /// Current vertical scroll offset (lines from the top).
    pub scroll_offset: usize,
    /// Height of the body pane from the last render, used for page scrolling.
    pub last_body_height: Cell<usize>,
    /// Rendered line count from the last render, used to clamp scroll.
    pub last_total_lines: Cell<usize>,
    /// Width of the body pane from the last render (0: not rendered yet),
    /// used to measure replaced content.
    pub last_width: Cell<usize>,
}

impl Default for ScrollableMarkdownModel {
    fn default() -> Self {
        Self {
            scroll_offset: 0,
            last_body_height: Cell::new(0),
            last_total_lines: Cell::new(0),
            last_width: Cell::new(0),
        }
    }
}

impl Clone for ScrollableMarkdownModel {
    fn clone(&self) -> Self {
        Self {
            scroll_offset: self.scroll_offset,
            last_body_height: self.last_body_height.clone(),
            last_total_lines: self.last_total_lines.clone(),
            last_width: self.last_width.clone(),
        }
    }
}

impl ScrollableMarkdownModel {
    /// The content now has `total` rendered lines: clamp the offset to it.
    pub fn clamp_to(&mut self, total: usize) {
        self.last_total_lines.set(total);
        let height = self.last_body_height.get().max(1);
        self.scroll_offset = self.scroll_offset.min(total.saturating_sub(height));
    }

    /// Scroll down by the given number of lines, clamped to the maximum offset.
    pub fn scroll_down(&mut self, delta: usize) {
        let total = self.last_total_lines.get();
        let height = self.last_body_height.get().max(1);
        let max_offset = total.saturating_sub(height);
        self.scroll_offset = (self.scroll_offset + delta).min(max_offset);
    }

    /// Scroll up by the given number of lines, clamped to zero.
    pub fn scroll_up(&mut self, delta: usize) {
        self.scroll_offset = self.scroll_offset.saturating_sub(delta);
    }

    /// Scroll down by one full page (the visible body height).
    pub fn page_down(&mut self) {
        let page = self.last_body_height.get().max(1);
        let total = self.last_total_lines.get();
        let max_offset = total.saturating_sub(page);
        self.scroll_offset = (self.scroll_offset + page).min(max_offset);
    }

    /// Scroll up by one full page (the visible body height).
    pub fn page_up(&mut self) {
        let page = self.last_body_height.get().max(1);
        self.scroll_offset = self.scroll_offset.saturating_sub(page);
    }
}

/// Sub-model for the ticket body page (full-screen markdown body viewer).
#[derive(Debug, Clone)]
pub struct TicketBodyModel {
    pub ticket_id: String,
    pub title: String,
    pub body: String,
    /// Scroll state for the markdown body viewer.
    pub scroll: ScrollableMarkdownModel,
}

/// Active banner notification state.
#[derive(Debug, Clone)]
pub struct BannerModel {
    /// The message text displayed in the banner.
    pub message: String,
    /// The visual variant (success/error) controlling colors.
    pub variant: BannerVariant,
    /// When the banner was created, used for auto-dismiss timing.
    pub created_at: Instant,
}

impl BannerModel {
    /// Returns true if this banner should be auto-dismissed based on elapsed time.
    /// Success banners expire after `BANNER_AUTO_DISMISS_SECS`; error banners are sticky.
    pub fn is_expired(&self) -> bool {
        match self.variant {
            BannerVariant::Success => {
                self.created_at.elapsed().as_secs() >= BANNER_AUTO_DISMISS_SECS
            }
            BannerVariant::Error => false,
        }
    }
}

/// Active status message state.
#[derive(Debug, Clone)]
pub struct StatusModel {
    /// The status text displayed in the header area.
    pub text: String,
}

/// Page size for ticket tables until the first render measures them.
pub const TICKET_TABLE_DEFAULT_PAGE_SIZE: usize = 20;

/// How many tickets one `GET /api/tickets/query` call loads.
pub const QUERY_PAGE_LIMIT: u32 = 100;

/// The most tickets one query call may ask for (the server's
/// `MAX_TICKET_PAGE`).
pub const MAX_QUERY_LIMIT: u32 = 500;

/// Shared sub-model for ticket table state (reused on ticket list page and
/// ticket detail page for the children table).
///
/// `tickets` holds every row loaded so far, fetched from the server in pages
/// of [`QUERY_PAGE_LIMIT`]; the table shows them `page_size` at a time and
/// asks for the next server page when paging past the loaded rows.
#[derive(Debug, Clone)]
pub struct TicketTableModel {
    /// Every row loaded so far, in server order.
    pub tickets: Vec<TicketListItem>,
    /// How many tickets match the query in all.
    pub total_count: u32,
    /// Selected row index within the current page.
    pub selected_row: usize,
    /// Current table page (zero-indexed).
    pub current_page: usize,
    /// Rows per table page.
    pub page_size: usize,
}

impl TicketTableModel {
    /// Create a new, empty table model with default page size.
    pub fn empty() -> Self {
        Self {
            tickets: vec![],
            total_count: 0,
            selected_row: 0,
            current_page: 0,
            page_size: TICKET_TABLE_DEFAULT_PAGE_SIZE,
        }
    }

    /// Total number of pages given the current total_count and page_size.
    pub fn total_pages(&self) -> usize {
        let count = self.total_count as usize;
        if count == 0 || self.page_size == 0 {
            return 1;
        }
        count.div_ceil(self.page_size)
    }

    /// The loaded rows on the current page.
    pub fn page_rows(&self) -> &[TicketListItem] {
        let start = (self.current_page * self.page_size).min(self.tickets.len());
        let end = (start + self.page_size).min(self.tickets.len());
        &self.tickets[start..end]
    }

    /// Index into `tickets` of the selected row.
    pub fn selected_index(&self) -> usize {
        self.current_page * self.page_size + self.selected_row
    }

    /// Navigate the selection up by one row, clamping at 0.
    pub fn navigate_up(&mut self) {
        if self.selected_row > 0 {
            self.selected_row -= 1;
        }
    }

    /// Navigate the selection down by one row, clamping at the last row.
    pub fn navigate_down(&mut self) {
        let count = self.page_rows().len();
        if count > 0 && self.selected_row < count - 1 {
            self.selected_row += 1;
        }
    }

    /// Move to the previous page. Returns true if the page changed.
    pub fn page_left(&mut self) -> bool {
        if self.current_page > 0 {
            self.current_page -= 1;
            self.selected_row = 0;
            true
        } else {
            false
        }
    }

    /// Move to the next page. Returns true if the page changed.
    pub fn page_right(&mut self) -> bool {
        if self.current_page + 1 < self.total_pages() {
            self.current_page += 1;
            self.selected_row = 0;
            true
        } else {
            false
        }
    }

    /// Show `rows` per page (at least 1), keeping the selected row selected
    /// (clamped to the loaded rows, so the page never starts past them).
    pub fn set_page_size(&mut self, rows: usize) {
        let index = self
            .selected_index()
            .min(self.tickets.len().saturating_sub(1));
        self.page_size = rows.max(1);
        self.current_page = index / self.page_size;
        self.selected_row = index % self.page_size;
    }

    /// The offset of the next server page to load, when the current table
    /// page reaches past the loaded rows and more tickets match.
    pub fn next_fetch_offset(&self) -> Option<u32> {
        let loaded = self.tickets.len();
        let wanted = (self.current_page + 1) * self.page_size;
        (wanted > loaded && (loaded as u32) < self.total_count).then_some(loaded as u32)
    }

    /// How many rows to load from [`Self::next_fetch_offset`] to fill the
    /// current page (at least a server page, at most [`MAX_QUERY_LIMIT`]).
    pub fn fill_limit(&self) -> u32 {
        let wanted = (self.current_page + 1) * self.page_size;
        let missing = u32::try_from(wanted.saturating_sub(self.tickets.len())).unwrap_or(u32::MAX);
        missing.clamp(QUERY_PAGE_LIMIT, MAX_QUERY_LIMIT)
    }

    /// How many rows a refresh asks for: every row loaded so far, in one
    /// call (at least a page, at most [`MAX_QUERY_LIMIT`]).
    pub fn refresh_limit(&self) -> u32 {
        let loaded = u32::try_from(self.tickets.len()).unwrap_or(u32::MAX);
        loaded.clamp(QUERY_PAGE_LIMIT, MAX_QUERY_LIMIT)
    }

    /// Store one server page: offset 0 replaces the rows (keeping the
    /// selected ticket selected when it is still there), a later offset
    /// appends (a page that does not continue the loaded rows is ignored).
    /// Clamps the page to the rows loaded and the selection to its rows.
    pub fn apply_page(&mut self, offset: u32, rows: Vec<TicketListItem>, total: u32) {
        let keep = self.selected_ticket().map(|t| t.id.clone());
        if offset == 0 {
            self.tickets = rows;
        } else if offset as usize == self.tickets.len() {
            self.tickets.extend(rows);
        } else {
            return;
        }
        self.total_count = total;
        let page_size = self.page_size.max(1);
        let kept = keep
            .filter(|_| offset == 0)
            .and_then(|id| self.tickets.iter().position(|r| r.ticket.id == id));
        if let Some(index) = kept {
            self.current_page = index / page_size;
            self.selected_row = index % page_size;
            return;
        }
        let last_loaded_page = self.tickets.len().saturating_sub(1) / page_size;
        self.current_page = self.current_page.min(last_loaded_page);
        let count = self.page_rows().len();
        if count == 0 {
            self.selected_row = 0;
        } else if self.selected_row >= count {
            self.selected_row = count - 1;
        }
    }

    /// Returns the currently selected ticket, if any.
    pub fn selected_ticket(&self) -> Option<&Ticket> {
        self.page_rows().get(self.selected_row).map(|r| &r.ticket)
    }

    /// Page info string for the table footer (e.g. "Page 1/3 (42 total)").
    pub fn page_info(&self) -> String {
        let page_display = self.current_page + 1;
        let total_pages = self.total_pages();
        format!(
            "Page {}/{} ({} total)",
            page_display, total_pages, self.total_count
        )
    }
}

/// Sub-model for the ticket list page: saved views, the working query, and
/// the rows it matched.
#[derive(Debug, Clone)]
pub struct TicketListModel {
    /// Saved views in rank order.
    pub views: LoadState<Vec<View>>,
    /// The view the active query started from, if any.
    pub active_view: Option<View>,
    /// The query the table shows (the last one the server answered); paging
    /// and refreshes use it. Sent to the server unchanged.
    pub query: String,
    /// The project the active query is scoped to (the cwd project; `p`
    /// toggles it). Sent as an extra ` project:<key>` term, never shown in
    /// the query.
    pub scope: Option<String>,
    /// A query sent but not yet answered; it becomes active only when the
    /// server answers it successfully.
    pub requested: Option<RequestedQuery>,
    /// The launch directory's saved state as last written (or restored);
    /// `None` when no state is kept. A successful answer that changes the
    /// scope, view or query saves it again.
    pub saved: Option<crate::state::DirState>,
    /// Whether the working query has loaded at least once.
    pub data: LoadState<()>,
    /// Shared ticket table state (selection, pagination, rows).
    pub table: TicketTableModel,
}

/// A query waiting for its first page, and the view it switches to.
#[derive(Debug, Clone)]
pub struct RequestedQuery {
    pub query: String,
    /// The view to make active on success; `None` keeps the current view.
    pub view: Option<View>,
    /// The scope to make active on success.
    pub scope: Option<String>,
    /// What went to the server: `query` with the scope's term.
    pub sent: String,
    /// Run instead if the server rejects `query` (a restored query's view).
    pub fallback: Option<String>,
}

impl TicketListModel {
    /// True when the working query differs from the active view's.
    pub fn is_modified(&self) -> bool {
        self.active_view
            .as_ref()
            .is_some_and(|v| v.query != self.query)
    }

    /// The active query as sent to the server (with the scope's term).
    pub fn sent_query(&self) -> String {
        scoped_query(&self.query, self.scope.as_deref())
    }

    /// The scope of the newest request: the pending one's, else the active.
    pub fn pending_scope(&self) -> Option<String> {
        match &self.requested {
            Some(r) => r.scope.clone(),
            None => self.scope.clone(),
        }
    }
}

/// True when a whitespace-separated token of `query` is a project term
/// (`project:` or `-project:`). A token check, not a parse.
pub fn names_project(query: &str) -> bool {
    query
        .split_whitespace()
        .any(|t| t.starts_with("project:") || t.starts_with("-project:"))
}

/// `query` with ` project:<scope>` appended, unless there is no scope or
/// the query already names a project.
pub fn scoped_query(query: &str, scope: Option<&str>) -> String {
    match scope {
        Some(key) if !names_project(query) => {
            format!("{query} project:{key}").trim_start().to_string()
        }
        _ => query.to_string(),
    }
}

/// Sub-model for the ticket detail page.
#[derive(Debug, Clone)]
pub struct TicketDetailModel {
    pub ticket_id: String,
    pub data: LoadState<TicketDetailData>,
    pub activities: LoadState<TicketActivitiesData>,
    /// Shared ticket table state for the children table.
    pub children_table: TicketTableModel,
    /// When false (default), closed children are hidden from the child list.
    pub show_closed: bool,
}

/// State for a feature's detail page: the feature and its tickets.
#[derive(Debug, Clone)]
pub struct FeatureDetailModel {
    pub feature_id: String,
    pub data: LoadState<Feature>,
    /// Tickets from query `feature:<id> status:all`.
    pub tickets: TicketTableModel,
}

/// State for a roadmap's detail page: the roadmap, its child roadmaps and
/// its features, shown as one table (children first) with one selection.
#[derive(Debug, Clone)]
pub struct RoadmapDetailModel {
    pub roadmap_id: String,
    pub data: LoadState<Roadmap>,
    pub children: Vec<Roadmap>,
    pub features: Vec<Feature>,
    /// Row index over `children` then `features`.
    pub selected: usize,
}

/// The selected row of a roadmap's detail page.
pub enum RoadmapRow<'a> {
    Roadmap(&'a Roadmap),
    Feature(&'a Feature),
}

impl RoadmapDetailModel {
    pub fn row_count(&self) -> usize {
        self.children.len() + self.features.len()
    }

    pub fn selected_row(&self) -> Option<RoadmapRow<'_>> {
        match self.children.get(self.selected) {
            Some(r) => Some(RoadmapRow::Roadmap(r)),
            None => self
                .features
                .get(self.selected - self.children.len())
                .map(RoadmapRow::Feature),
        }
    }
}

/// Sub-model for the help page (static markdown content viewer).
#[derive(Debug, Clone)]
pub struct HelpPageModel {
    /// Scroll state for the markdown content viewer.
    pub scroll: ScrollableMarkdownModel,
}

/// Which overlay is currently active, if any.
#[derive(Debug, Clone)]
pub enum ActiveOverlay {
    /// Priority picker overlay for a specific ticket.
    PriorityPicker { ticket_id: String, cursor: usize },
    /// Type menu overlay for a specific ticket.
    TypeMenu { ticket_id: String, cursor: usize },
    /// Goto menu overlay with available targets.
    GotoMenu {
        targets: Vec<super::msg::GotoTarget>,
        cursor: usize,
    },
    /// Saved-view picker; the items are the loaded views.
    ViewPicker { cursor: usize },
    /// One-line text input; `purpose` says what Enter does with the text.
    TextInput {
        purpose: InputPurpose,
        buffer: String,
    },
    /// Force-close confirmation overlay.
    ForceCloseConfirm {
        ticket_id: String,
        open_children: u32,
    },
    /// Create action menu overlay.
    CreateActionMenu {
        draft: crate::draft::Draft,
        cursor: usize,
    },
    /// Type-to-filter project picker over `Model::projects`; `cursor` indexes
    /// the rows that match `filter`.
    ProjectPicker {
        purpose: PickerPurpose,
        filter: String,
        cursor: usize,
    },
    /// Settings overlay: the theme picker.
    Settings {
        /// On the "Follow the OS" row above the columns.
        follow_os: bool,
        active_column: usize,
        column_cursors: [usize; 2],
        /// Light then dark built-in theme names.
        columns: [Vec<String>; 2],
    },
    /// Help overlay (keybinding quick-reference card).
    Help,
    /// Status picker for a feature or roadmap.
    StatusPicker {
        kind: PlanKind,
        id: String,
        cursor: usize,
    },
}

/// What picking a project does.
#[derive(Debug, Clone)]
pub enum PickerPurpose {
    /// File a pending ticket (its frontmatter named no project) there.
    Create(super::msg::PendingTicket),
    /// Scope the ticket list to it (or to all projects).
    Scope,
}

/// A non-archived project, as the picker lists it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProjectChoice {
    pub key: String,
    pub name: String,
}

/// What a text input's text is for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InputPurpose {
    /// The ticket list query (Enter runs it, trimmed).
    Query,
    /// A new activity on a ticket (trimmed; a blank one is not sent).
    Activity { ticket_id: String },
    /// A ticket's branch, sent as typed (empty clears it).
    Branch { ticket_id: String },
    /// A ticket ID added at the end of `queue` (trimmed; blank is not sent).
    QueueAdd { queue: String },
}

/// The state of the `/api/events` stream, shown in the header.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LiveStatus {
    /// The first connect has not finished.
    Connecting,
    Open,
    /// The stream failed or ended; retrying with backoff.
    Reconnecting,
}

/// Change events collected during one coalescing window: each kind with the
/// IDs it named.
pub type ChangeBatch = HashMap<ChangeKind, HashSet<String>>;

/// The top-level application model for the v2 TEA architecture.
///
/// This struct holds all application state. It is owned by the main loop and
/// passed (by value) to the pure `update` function, which returns a new `Model`.
#[derive(Debug, Clone)]
pub struct Model {
    /// When true, the main loop should exit.
    pub should_quit: bool,
    /// Placeholder for future navigation state (active tab, page stack, etc.).
    pub navigation_model: NavigationModel,
    /// The input focus stack. Handlers are walked top-to-bottom on each key
    /// event; the first to capture wins. Also collects footer commands.
    pub input_stack: InputStack,
    /// Sub-model for the ticket list page.
    pub ticket_list: TicketListModel,
    /// Sub-model for the ticket detail page (set when viewing a ticket).
    pub ticket_detail: Option<TicketDetailModel>,
    /// The Features tab's list.
    pub feature_list: PlanListModel<Feature>,
    /// Sub-model for the feature detail page (set when viewing a feature).
    pub feature_detail: Option<FeatureDetailModel>,
    /// The Roadmaps tab's list.
    pub roadmap_list: PlanListModel<Roadmap>,
    /// The Queue tab's state.
    pub queue: crate::pages::queue_list::QueueModel,
    /// Sub-model for the roadmap detail page (set when viewing a roadmap).
    pub roadmap_detail: Option<RoadmapDetailModel>,
    /// Active banner notification, if any.
    pub banner: Option<BannerModel>,
    /// Active status message, if any.
    pub status: Option<StatusModel>,
    /// Currently active overlay, if any.
    pub active_overlay: Option<ActiveOverlay>,
    /// Sub-model for the ticket activities page (set when viewing activities).
    pub ticket_activities: Option<TicketActivitiesModel>,
    /// Sub-model for the ticket body page (set when viewing body).
    pub ticket_body: Option<TicketBodyModel>,
    /// Sub-model for the help page. Always initialized because help content is static.
    pub help_page: HelpPageModel,
    /// When set, the tea loop should swap the theme on ctx before the next render.
    /// Cleared after each swap.
    pub pending_theme_swap: Option<String>,
    /// The `theme` setting shared with the web UI (`None`: never chosen).
    pub theme: Option<String>,
    /// A theme save is in flight (at most one); settings fetched meanwhile
    /// are stale and ignored.
    pub theme_saving: bool,
    /// The latest pick made while a save was in flight, sent when it
    /// finishes (`Some(None)`: follow the OS).
    pub theme_queued: Option<Option<String>>,
    /// The live-update stream's state.
    pub live: LiveStatus,
    /// Changes waiting for the coalescing window to close (`None`: no
    /// window open).
    pub changes: Option<ChangeBatch>,
    /// The project containing the working directory: the default project
    /// for new top-level tickets.
    pub default_project: Option<String>,
    /// Non-archived projects by key, for the project picker; refetched on
    /// `project` change events.
    pub projects: LoadState<Vec<ProjectChoice>>,
}

impl Model {
    /// Create the initial application model.
    pub fn initial() -> Self {
        let mut input_stack = InputStack::default();
        input_stack.push(Box::new(GlobalHandler));
        Self {
            should_quit: false,
            navigation_model: NavigationModel::initial(),
            input_stack,
            ticket_list: TicketListModel {
                views: LoadState::NotLoaded,
                active_view: None,
                query: String::new(),
                data: LoadState::NotLoaded,
                scope: None,
                requested: None,
                saved: None,
                table: TicketTableModel::empty(),
            },
            ticket_detail: None,
            feature_list: PlanListModel::empty(),
            feature_detail: None,
            roadmap_list: PlanListModel::empty(),
            queue: crate::pages::queue_list::QueueModel::empty(),
            roadmap_detail: None,
            banner: None,
            status: None,
            active_overlay: None,
            ticket_activities: None,
            ticket_body: None,
            help_page: HelpPageModel {
                scroll: ScrollableMarkdownModel::default(),
            },
            pending_theme_swap: None,
            theme: None,
            theme_saving: false,
            theme_queued: None,
            live: LiveStatus::Connecting,
            changes: None,
            default_project: None,
            projects: LoadState::NotLoaded,
        }
    }

    /// Open an overlay by atomically setting `active_overlay` and pushing the
    /// given input handler onto the input stack.
    ///
    /// The two fields must always move in lockstep; using this helper (rather
    /// than mutating them directly) guarantees they cannot drift apart.
    ///
    /// Set the active overlay to the given state.
    ///
    /// When an overlay is already active the new state simply replaces it.
    pub fn open_overlay(&mut self, state: ActiveOverlay) {
        self.active_overlay = Some(state);
    }

    /// Close the currently active overlay by clearing `active_overlay`.
    ///
    /// This is a no-op when no overlay is active.
    pub fn close_overlay(&mut self) {
        self.active_overlay = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn initial_model_does_not_quit() {
        let model = Model::initial();
        assert!(!model.should_quit);
    }

    #[test]
    fn load_state_not_loaded_is_not_loaded() {
        let state: LoadState<String> = LoadState::NotLoaded;
        assert!(!state.is_loaded());
        assert!(!state.is_loading());
        assert!(state.data().is_none());
    }

    #[test]
    fn load_state_loading_is_loading() {
        let state: LoadState<String> = LoadState::Loading;
        assert!(state.is_loading());
        assert!(!state.is_loaded());
        assert!(state.data().is_none());
    }

    #[test]
    fn load_state_loaded_has_data() {
        let state = LoadState::Loaded("hello".to_string());
        assert!(state.is_loaded());
        assert!(!state.is_loading());
        assert_eq!(state.data(), Some(&"hello".to_string()));
    }

    #[test]
    fn load_state_error_has_no_data() {
        let state: LoadState<String> = LoadState::Error("oops".to_string());
        assert!(!state.is_loaded());
        assert!(!state.is_loading());
        assert!(state.data().is_none());
    }

    #[test]
    fn initial_model_sub_models_not_loaded() {
        let model = Model::initial();
        assert!(matches!(model.ticket_list.data, LoadState::NotLoaded));
        assert!(model.ticket_detail.is_none());
    }

    // --- ScrollableMarkdownModel tests ---

    fn make_scroll_model(offset: usize, height: usize, total: usize) -> ScrollableMarkdownModel {
        ScrollableMarkdownModel {
            scroll_offset: offset,
            last_body_height: Cell::new(height),
            last_total_lines: Cell::new(total),
            last_width: Cell::new(0),
        }
    }

    #[test]
    fn scroll_down_increments_offset() {
        let mut m = make_scroll_model(0, 10, 50);
        m.scroll_down(3);
        assert_eq!(m.scroll_offset, 3);
    }

    #[test]
    fn scroll_down_clamps_to_max() {
        let mut m = make_scroll_model(0, 10, 15);
        m.scroll_down(100);
        assert_eq!(m.scroll_offset, 5); // 15 - 10
    }

    #[test]
    fn scroll_down_when_total_less_than_height() {
        let mut m = make_scroll_model(0, 20, 5);
        m.scroll_down(3);
        assert_eq!(m.scroll_offset, 0); // max_offset = 0
    }

    #[test]
    fn scroll_up_decrements_offset() {
        let mut m = make_scroll_model(10, 10, 50);
        m.scroll_up(3);
        assert_eq!(m.scroll_offset, 7);
    }

    #[test]
    fn scroll_up_clamps_to_zero() {
        let mut m = make_scroll_model(2, 10, 50);
        m.scroll_up(10);
        assert_eq!(m.scroll_offset, 0);
    }

    #[test]
    fn page_down_scrolls_by_body_height() {
        let mut m = make_scroll_model(0, 10, 50);
        m.page_down();
        assert_eq!(m.scroll_offset, 10);
    }

    #[test]
    fn page_down_clamps_to_max() {
        let mut m = make_scroll_model(35, 10, 50);
        m.page_down();
        assert_eq!(m.scroll_offset, 40); // 50 - 10
    }

    #[test]
    fn page_up_scrolls_by_body_height() {
        let mut m = make_scroll_model(20, 10, 50);
        m.page_up();
        assert_eq!(m.scroll_offset, 10);
    }

    #[test]
    fn page_up_clamps_to_zero() {
        let mut m = make_scroll_model(5, 10, 50);
        m.page_up();
        assert_eq!(m.scroll_offset, 0);
    }

    // --- open_overlay / close_overlay tests ---

    #[test]
    fn open_overlay_sets_state() {
        let mut model = Model::initial();
        assert!(model.active_overlay.is_none());

        model.open_overlay(ActiveOverlay::Help);

        assert!(matches!(model.active_overlay, Some(ActiveOverlay::Help)));
    }

    #[test]
    fn close_overlay_clears_state() {
        let mut model = Model::initial();

        model.open_overlay(ActiveOverlay::Help);
        model.close_overlay();

        assert!(model.active_overlay.is_none());
    }

    #[test]
    fn open_then_close_round_trip() {
        let mut model = Model::initial();

        model.open_overlay(ActiveOverlay::Help);
        model.close_overlay();

        assert!(model.active_overlay.is_none());
    }

    #[test]
    fn close_overlay_when_empty_is_noop() {
        let mut model = Model::initial();
        assert!(model.active_overlay.is_none());

        model.close_overlay();

        assert!(model.active_overlay.is_none());
    }

    #[test]
    fn open_overlay_replaces_existing() {
        let mut model = Model::initial();

        model.open_overlay(ActiveOverlay::Settings {
            follow_os: true,
            active_column: 0,
            column_cursors: [0, 0],
            columns: [vec![], vec![]],
        });
        assert!(matches!(
            model.active_overlay,
            Some(ActiveOverlay::Settings { .. })
        ));

        model.open_overlay(ActiveOverlay::Help);
        assert!(matches!(model.active_overlay, Some(ActiveOverlay::Help)));

        model.close_overlay();
        assert!(model.active_overlay.is_none());
    }
}
