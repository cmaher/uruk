//! What the Features and Roadmaps list pages share: loading, keys
//! (open, status, J/K among siblings), and small render helpers.

use ratatui::buffer::Buffer;
use ratatui::layout::{Constraint, Rect};
use ratatui::style::Style;
use ratatui::widgets::{Paragraph, Widget};
use urukui::api::{PlanStatus, TicketCounts};

use crate::cmd::Cmd;
use crate::components::ThemedTable;
use crate::components::banner::BannerVariant;
use crate::context::TuiContext;
use crate::model::{LoadState, Model};
use crate::msg::{Msg, OverlayMsg, PlanOpMsg};
use crate::navigation::PageId;
use crate::plan::{PlanItem, PlanKind, PlanListModel, PlanNav, rank_request};

/// One list page: its kind, where its rows live, how a row opens, its fetch.
pub struct ListPage<T: 'static> {
    pub kind: PlanKind,
    pub list: fn(&mut Model) -> &mut PlanListModel<T>,
    pub open: fn(&T) -> PageId,
    pub fetch: fn() -> Cmd,
    /// Puts fetched rows in the tab's order (siblings adjacent).
    pub order: fn(&Model, Vec<T>) -> Vec<T>,
}

/// Page init: refetch, keeping the rows on screen once loaded.
pub fn start_fetch<T: PlanItem>(model: &mut Model, page: &ListPage<T>) -> Cmd {
    let list = (page.list)(model);
    if !list.data.is_loaded() {
        list.data = LoadState::Loading;
    }
    (page.fetch)()
}

/// Apply fetched rows; an error before the first load replaces the page.
pub fn apply<T: PlanItem>(
    mut model: Model,
    page: &ListPage<T>,
    result: Result<Vec<T>, String>,
) -> (Model, Vec<Cmd>) {
    let result = result.map(|items| (page.order)(&model, items));
    let list = (page.list)(&mut model);
    match result {
        Ok(items) => {
            list.apply(items);
            (model, vec![])
        }
        Err(message) => {
            if !list.data.is_loaded() {
                list.data = LoadState::Error(message.clone());
            }
            show_error(model, message)
        }
    }
}

pub fn handle_nav<T: PlanItem>(
    mut model: Model,
    page: &ListPage<T>,
    nav: PlanNav,
) -> (Model, Vec<Cmd>) {
    let list = (page.list)(&mut model);
    match nav {
        PlanNav::Navigate { delta } => {
            list.navigate(delta);
            (model, vec![])
        }
        PlanNav::Refresh => (model, vec![(page.fetch)()]),
        PlanNav::Select => match list.selected_item().map(page.open) {
            Some(target) => push(model, target),
            None => (model, vec![]),
        },
        PlanNav::Status => match list.selected_item() {
            Some(item) => {
                let msg = status_picker(page.kind, item.id(), item.status());
                crate::update::update(model, msg)
            }
            None => (model, vec![]),
        },
        PlanNav::Rank { delta } => {
            let request = rank_request(&list.items, list.selected, delta);
            rank(model, page.kind, request)
        }
        PlanNav::PageLeft | PlanNav::PageRight | PlanNav::Description => (model, vec![]),
    }
}

/// Send a rank request, when there is one.
pub fn rank(
    model: Model,
    kind: PlanKind,
    request: Option<(String, urukui::api::Rank)>,
) -> (Model, Vec<Cmd>) {
    match request {
        Some((id, rank)) => {
            crate::update::update(model, Msg::PlanOp(PlanOpMsg::Rank { kind, id, rank }))
        }
        None => (model, vec![]),
    }
}

/// Push `page` onto the active tab's stack.
pub fn push(mut model: Model, page: PageId) -> (Model, Vec<Cmd>) {
    let mut nav = std::mem::replace(
        &mut model.navigation_model,
        crate::navigation::NavigationModel::initial(),
    );
    let cmds = nav.push(page, &mut model);
    model.navigation_model = nav;
    (model, cmds)
}

pub fn status_picker(kind: PlanKind, id: &str, current: PlanStatus) -> Msg {
    Msg::Overlay(OverlayMsg::OpenStatusPicker {
        kind,
        id: id.to_string(),
        current,
    })
}

pub fn show_error(model: Model, message: String) -> (Model, Vec<Cmd>) {
    let variant = BannerVariant::Error;
    crate::update::update(model, Msg::BannerShow { message, variant })
}

/// `open/in progress/in review/to verify/closed` ticket counts.
pub fn counts_cell(c: &TicketCounts) -> String {
    format!(
        "{}/{}/{}/{}/{}",
        c.open, c.in_progress, c.in_review, c.to_verify, c.closed
    )
}

/// Render a list's state: loading, error, empty (`noun`), or its table.
pub fn render_list<T>(
    area: Rect,
    buf: &mut Buffer,
    ctx: &TuiContext,
    list: &PlanListModel<T>,
    noun: &str,
    table: impl FnOnce() -> ThemedTable<'static>,
) {
    match &list.data {
        LoadState::Loaded(()) if list.items.is_empty() => {
            message(area, buf, ctx, &format!("No {noun}"));
        }
        LoadState::Loaded(()) => {
            let mut table = table();
            table.selected = Some(list.selected);
            table.page_info = Some(format!("{} {noun}", list.items.len()));
            table.render(area, buf, ctx);
        }
        LoadState::Error(e) => message(area, buf, ctx, &format!("Error: {e}")),
        LoadState::NotLoaded | LoadState::Loading => message(area, buf, ctx, "Loading..."),
    }
}

/// A table with these columns (`(header, width)`) and rows.
pub fn table(
    columns: &[(&'static str, Constraint)],
    rows: Vec<Vec<String>>,
) -> ThemedTable<'static> {
    ThemedTable {
        headers: columns.iter().map(|c| c.0).collect(),
        rows,
        selected: None,
        widths: columns.iter().map(|c| c.1).collect(),
        page_info: None,
    }
}

/// A column asking for the width of its longest ID (`mcraft-F12`), at least
/// `min`; a terminal too narrow for every column (about 60) still cuts IDs.
pub fn id_width<'a>(ids: impl Iterator<Item = &'a str>, min: usize) -> Constraint {
    let longest = ids.map(str::len).max().unwrap_or(0);
    Constraint::Length((longest + 1).max(min) as u16)
}

/// A one-line message (loading, error, empty).
pub fn message(area: Rect, buf: &mut Buffer, ctx: &TuiContext, text: &str) {
    let style = Style::default()
        .fg(ctx.theme.base_content)
        .bg(ctx.theme.base_100);
    Paragraph::new(text.to_string())
        .style(style)
        .render(area, buf);
}

/// The text of a rendered buffer, row by row (for tests).
#[cfg(test)]
pub fn buffer_text(buf: &Buffer) -> String {
    let area = buf.area;
    (0..area.height)
        .flat_map(|y| (0..area.width).map(move |x| (x, y)))
        .map(|p| buf[p].symbol().to_string())
        .collect()
}
