use std::cell::Cell;
use std::collections::HashSet;
use std::time::{Duration, Instant};

use ur_rpc::proto::ticket::{ActivityEntry, GetTicketResponse};
use urukui::api::{Ticket, TicketListItem, View};

use super::components::banner::BannerVariant;
use super::input::{GlobalHandler, InputStack};
use super::navigation::{NavigationModel, TabId};

/// Duration after which success banners auto-dismiss.
const BANNER_AUTO_DISMISS_SECS: u64 = 5;

/// Cooldown duration between batched UI event fetches.
const THROTTLE_COOLDOWN: Duration = Duration::from_millis(200);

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
    pub detail: GetTicketResponse,
}

/// Data loaded for ticket activities.
#[derive(Debug, Clone)]
pub struct TicketActivitiesData {
    pub activities: Vec<ActivityEntry>,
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
}

impl Default for ScrollableMarkdownModel {
    fn default() -> Self {
        Self {
            scroll_offset: 0,
            last_body_height: Cell::new(0),
            last_total_lines: Cell::new(0),
        }
    }
}

impl Clone for ScrollableMarkdownModel {
    fn clone(&self) -> Self {
        Self {
            scroll_offset: self.scroll_offset,
            last_body_height: self.last_body_height.clone(),
            last_total_lines: self.last_total_lines.clone(),
        }
    }
}

impl ScrollableMarkdownModel {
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

/// The result of flushing the UI event throttle.
pub struct ThrottleFlushResult {
    /// Tabs whose data has changed since the last flush.
    pub dirty_tabs: HashSet<TabId>,
}

/// Tracks which tabs have dirty data from UI events and manages a cooldown
/// window so that rapid-fire events are batched into periodic fetches.
#[derive(Debug, Clone)]
pub struct UiEventThrottle {
    /// Tabs whose data has changed since the last flush.
    pub dirty: HashSet<TabId>,
    /// When the current cooldown window started, if one is active.
    pub cooldown_start: Option<Instant>,
}

impl UiEventThrottle {
    /// Create a new throttle with no dirty tabs and no active cooldown.
    pub fn new() -> Self {
        Self {
            dirty: HashSet::new(),
            cooldown_start: None,
        }
    }

    /// Mark the given tabs as dirty (their data has changed).
    pub fn mark_dirty(&mut self, tabs: impl IntoIterator<Item = TabId>) {
        self.dirty.extend(tabs);
    }

    /// Returns true if the cooldown has elapsed and there are dirty tabs
    /// waiting to be flushed.
    pub fn should_flush(&self) -> bool {
        if self.dirty.is_empty() {
            return false;
        }
        match self.cooldown_start {
            None => true,
            Some(start) => start.elapsed() >= THROTTLE_COOLDOWN,
        }
    }

    /// Drain all dirty tabs and restart the cooldown timer.
    ///
    /// The caller is responsible for issuing re-fetch commands for those tabs.
    pub fn flush(&mut self) -> ThrottleFlushResult {
        let tabs = std::mem::take(&mut self.dirty);
        if !tabs.is_empty() {
            self.cooldown_start = Some(Instant::now());
        }
        ThrottleFlushResult { dirty_tabs: tabs }
    }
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

/// Default page size for ticket tables (used when the render area height is
/// not yet known).
pub const TICKET_TABLE_DEFAULT_PAGE_SIZE: usize = 20;

/// How many tickets one `GET /api/tickets/query` call loads.
pub const QUERY_PAGE_LIMIT: u32 = 100;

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

    /// The offset of the next server page to load, when the current table
    /// page reaches past the loaded rows and more tickets match.
    pub fn next_fetch_offset(&self) -> Option<u32> {
        let loaded = self.tickets.len();
        let wanted = (self.current_page + 1) * self.page_size;
        (wanted > loaded && (loaded as u32) < self.total_count).then_some(loaded as u32)
    }

    /// Store one server page: offset 0 replaces the rows, a later offset
    /// appends (a page that does not continue the loaded rows is ignored).
    /// Clamps the page and selection to the rows now present.
    pub fn apply_page(&mut self, offset: u32, rows: Vec<TicketListItem>, total: u32) {
        if offset == 0 {
            self.tickets = rows;
        } else if offset as usize == self.tickets.len() {
            self.tickets.extend(rows);
        } else {
            return;
        }
        self.total_count = total;
        let last_page = self.total_pages() - 1;
        self.current_page = self.current_page.min(last_page);
        let count = self.page_rows().len();
        if count == 0 {
            self.selected_row = 0;
        } else if self.selected_row >= count {
            self.selected_row = count - 1;
        }
    }

    /// Update page size based on render area height. Returns true if the
    /// page size changed.
    pub fn update_page_size(&mut self, area_height: u16) -> bool {
        // 3 lines of chrome: 1 top border + 1 header row + 1 bottom border
        let chrome = 3u16;
        let available = area_height.saturating_sub(chrome) as usize;
        if available > 0 && available != self.page_size {
            self.page_size = available;
            self.current_page = 0;
            self.selected_row = 0;
            true
        } else {
            false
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
    /// The view the working query started from, if any.
    pub active_view: Option<View>,
    /// The query the table shows; sent to the server unchanged.
    pub query: String,
    /// Whether the working query has loaded at least once.
    pub data: LoadState<()>,
    /// Shared ticket table state (selection, pagination, rows).
    pub table: TicketTableModel,
}

impl TicketListModel {
    /// True when the working query differs from the active view's.
    pub fn is_modified(&self) -> bool {
        self.active_view
            .as_ref()
            .is_some_and(|v| v.query != self.query)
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
    /// Query text input.
    QueryInput { buffer: String },
    /// Force-close confirmation overlay.
    ForceCloseConfirm {
        ticket_id: String,
        open_children: i32,
    },
    /// Create action menu overlay.
    CreateActionMenu {
        pending: super::msg::PendingTicket,
        cursor: usize,
    },
    /// Project input text overlay.
    ProjectInput { buffer: String },
    /// Title input text overlay.
    TitleInput { buffer: String },
    /// Branch input text overlay for a specific ticket.
    BranchInput { buffer: String, ticket_id: String },
    /// Settings overlay.
    Settings {
        level: SettingsLevel,
        top_cursor: usize,
        active_column: usize,
        column_cursors: [usize; 3],
        light_themes: Vec<String>,
        dark_themes: Vec<String>,
        custom_themes: Vec<String>,
    },
    /// Help overlay (keybinding quick-reference card).
    Help,
}

/// Which level the settings overlay is showing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SettingsLevel {
    /// Top-level settings menu.
    TopLevel,
    /// Theme picker with three columns.
    ThemePicker,
}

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
    /// Throttle for UI event-driven data refreshes.
    pub ui_event_throttle: UiEventThrottle,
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
    /// Custom theme names from [tui.themes.*] in ur.toml, for the settings overlay.
    pub custom_theme_names: Vec<String>,
    /// Project filter scope, if any (e.g. `-p myproject`). Used by `update` to
    /// filter UI events by project.
    pub project_filter: Option<String>,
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
                table: TicketTableModel::empty(),
            },
            ticket_detail: None,
            ui_event_throttle: UiEventThrottle::new(),
            banner: None,
            status: None,
            active_overlay: None,
            ticket_activities: None,
            ticket_body: None,
            help_page: HelpPageModel {
                scroll: ScrollableMarkdownModel {
                    scroll_offset: 0,
                    last_body_height: Cell::new(0),
                    last_total_lines: Cell::new(0),
                },
            },
            pending_theme_swap: None,
            custom_theme_names: vec![],
            project_filter: None,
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

    #[test]
    fn throttle_new_has_no_dirty_tabs() {
        let throttle = UiEventThrottle::new();
        assert!(throttle.dirty.is_empty());
        assert!(throttle.cooldown_start.is_none());
    }

    #[test]
    fn throttle_mark_dirty_adds_tabs() {
        let mut throttle = UiEventThrottle::new();
        throttle.mark_dirty([TabId::Tickets, TabId::Help]);
        assert!(throttle.dirty.contains(&TabId::Tickets));
        assert!(throttle.dirty.contains(&TabId::Help));
    }

    #[test]
    fn throttle_should_flush_when_dirty_no_cooldown() {
        let mut throttle = UiEventThrottle::new();
        throttle.mark_dirty([TabId::Tickets]);
        assert!(throttle.should_flush());
    }

    #[test]
    fn throttle_should_not_flush_when_empty() {
        let throttle = UiEventThrottle::new();
        assert!(!throttle.should_flush());
    }

    #[test]
    fn throttle_should_not_flush_during_cooldown() {
        let mut throttle = UiEventThrottle::new();
        throttle.mark_dirty([TabId::Tickets]);
        throttle.cooldown_start = Some(Instant::now());
        assert!(!throttle.should_flush());
    }

    #[test]
    fn throttle_should_flush_after_cooldown_elapsed() {
        let mut throttle = UiEventThrottle::new();
        throttle.mark_dirty([TabId::Tickets]);
        throttle.cooldown_start = Some(Instant::now() - Duration::from_millis(300));
        assert!(throttle.should_flush());
    }

    #[test]
    fn throttle_flush_returns_dirty_and_clears() {
        let mut throttle = UiEventThrottle::new();
        throttle.mark_dirty([TabId::Tickets, TabId::Help]);
        let result = throttle.flush();
        assert!(result.dirty_tabs.contains(&TabId::Tickets));
        assert!(result.dirty_tabs.contains(&TabId::Help));
        assert!(throttle.dirty.is_empty());
        assert!(throttle.cooldown_start.is_some());
    }

    #[test]
    fn throttle_flush_empty_does_not_start_cooldown() {
        let mut throttle = UiEventThrottle::new();
        let result = throttle.flush();
        assert!(result.dirty_tabs.is_empty());
        assert!(throttle.cooldown_start.is_none());
    }

    #[test]
    fn throttle_accumulates_during_cooldown() {
        let mut throttle = UiEventThrottle::new();
        throttle.mark_dirty([TabId::Tickets]);
        let _ = throttle.flush();
        throttle.mark_dirty([TabId::Help]);
        assert!(!throttle.should_flush());
        assert!(throttle.dirty.contains(&TabId::Help));
    }

    #[test]
    fn initial_model_has_empty_throttle() {
        let model = Model::initial();
        assert!(model.ui_event_throttle.dirty.is_empty());
        assert!(model.ui_event_throttle.cooldown_start.is_none());
    }

    // --- ScrollableMarkdownModel tests ---

    fn make_scroll_model(offset: usize, height: usize, total: usize) -> ScrollableMarkdownModel {
        ScrollableMarkdownModel {
            scroll_offset: offset,
            last_body_height: Cell::new(height),
            last_total_lines: Cell::new(total),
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
            level: SettingsLevel::TopLevel,
            top_cursor: 0,
            active_column: 0,
            column_cursors: [0, 0, 0],
            light_themes: vec![],
            dark_themes: vec![],
            custom_themes: vec![],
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
