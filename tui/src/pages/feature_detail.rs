//! A feature's detail page: its fields, body, and its tickets (query
//! `feature:<id> status:all`) in the shared ticket table.

use crate::model::QUERY_PAGE_LIMIT;
use ratatui::buffer::Buffer;
use ratatui::layout::{Constraint, Layout, Rect};
use ratatui::style::Style;
use ratatui::text::{Line, Span};
use ratatui::widgets::{Paragraph, Widget};
use urukui::api::Feature;

use super::plan_list::{counts_cell, message, push, show_error, status_picker};
use crate::cmd::{Cmd, FetchCmd};
use crate::components::scrollable_markdown::render_scrollable_markdown;
use crate::components::ticket_table::{measure, render_ticket_table};
use crate::context::TuiContext;
use crate::model::{
    FeatureDetailModel, LoadState, Model, ScrollableMarkdownModel, TicketTableModel,
};
use crate::msg::{Msg, QueryPage, QueryTarget};
use crate::navigation::PageId;
use crate::plan::{COMMON_FOOTER, PlanHandler, PlanKind, PlanNav, status_name};

pub const HANDLER: PlanHandler = PlanHandler {
    name: "feature_detail",
    footer: &[
        ("S", "Status", false),
        ("d", "Description", false),
        ("r", "Refresh", false),
        COMMON_FOOTER[0],
        ("h/l", "Page", true),
        COMMON_FOOTER[1],
    ],
};

/// Lines of body shown on the page; `d` shows all of it.
const BODY_LINES: u16 = 6;

/// Page init: a fresh model for `feature_id` and its fetches.
pub fn start_fetch(model: &mut Model, feature_id: String) -> Cmd {
    model.feature_detail = Some(FeatureDetailModel {
        feature_id,
        data: LoadState::Loading,
        tickets: TicketTableModel::empty(),
    });
    fetch_cmd(model)
}

/// The feature and the first page of its tickets.
pub fn fetch_cmd(model: &Model) -> Cmd {
    let Some(detail) = &model.feature_detail else {
        return Cmd::None;
    };
    Cmd::batch(vec![
        Cmd::Fetch(FetchCmd::Feature {
            id: detail.feature_id.clone(),
        }),
        tickets_cmd(&detail.feature_id, 0, detail.tickets.refresh_limit()),
    ])
}

pub fn tickets_query(feature_id: &str) -> String {
    format!("feature:{feature_id} status:all")
}

pub fn tickets_cmd(feature_id: &str, offset: u32, limit: u32) -> Cmd {
    Cmd::Fetch(FetchCmd::QueryTickets {
        target: QueryTarget::Feature {
            feature_id: feature_id.to_string(),
        },
        q: tickets_query(feature_id),
        offset,
        limit,
    })
}

/// Apply the feature; answers for another feature are stale.
pub fn apply_feature(
    mut model: Model,
    id: &str,
    result: Result<Feature, String>,
) -> (Model, Vec<Cmd>) {
    let Some(detail) = model.feature_detail.as_mut().filter(|d| d.feature_id == id) else {
        return (model, vec![]);
    };
    match result {
        Ok(feature) => detail.data = LoadState::Loaded(feature),
        Err(e) if !detail.data.is_loaded() => detail.data = LoadState::Error(e),
        Err(e) => return show_error(model, e),
    }
    (model, vec![])
}

/// Apply one page of the feature's tickets; pages for another feature are stale.
pub fn apply_tickets(
    mut model: Model,
    feature_id: &str,
    offset: u32,
    result: Result<QueryPage, String>,
) -> (Model, Vec<Cmd>) {
    let Some(detail) = model
        .feature_detail
        .as_mut()
        .filter(|d| d.feature_id == feature_id)
    else {
        return (model, vec![]);
    };
    match result {
        Ok((rows, total)) => {
            detail.tickets.apply_page(offset, rows, total);
            (model, vec![])
        }
        Err(e) => show_error(model, e),
    }
}

pub fn handle_nav(mut model: Model, nav: PlanNav) -> (Model, Vec<Cmd>) {
    if nav == PlanNav::Refresh {
        let cmd = fetch_cmd(&model);
        return (model, vec![cmd]);
    }
    let Some(detail) = model.feature_detail.as_mut() else {
        return (model, vec![]);
    };
    let table = &mut detail.tickets;
    match nav {
        PlanNav::Navigate { delta } if delta < 0 => table.navigate_up(),
        PlanNav::Navigate { .. } => table.navigate_down(),
        PlanNav::PageLeft => {
            table.page_left();
        }
        PlanNav::PageRight => {
            if table.page_right()
                && let Some(offset) = table.next_fetch_offset()
            {
                let cmd = tickets_cmd(&detail.feature_id, offset, QUERY_PAGE_LIMIT);
                return (model, vec![cmd]);
            }
        }
        PlanNav::Select => {
            if let Some(t) = table.selected_ticket() {
                let page = PageId::TicketDetail {
                    ticket_id: t.id.clone(),
                };
                return push(model, page);
            }
        }
        PlanNav::Status => {
            if let LoadState::Loaded(f) = &detail.data {
                let msg = status_picker(PlanKind::Feature, &f.id, f.status);
                return crate::update::update(model, msg);
            }
        }
        PlanNav::Description => {
            if let LoadState::Loaded(f) = &detail.data {
                let page = PageId::TicketBody {
                    ticket_id: f.id.clone(),
                    title: f.title.clone(),
                    body: f.body.clone(),
                };
                return push(model, page);
            }
        }
        // The tickets are not one sibling list: no reordering here.
        PlanNav::Rank { .. } | PlanNav::Refresh => {}
    }
    (model, vec![])
}

/// Returns the tickets table's resize when its page size does not fit.
pub fn render(area: Rect, buf: &mut Buffer, ctx: &TuiContext, model: &Model) -> Option<Msg> {
    let Some(detail) = &model.feature_detail else {
        message(area, buf, ctx, "No feature selected");
        return None;
    };
    let feature = match &detail.data {
        LoadState::Loaded(f) => f,
        LoadState::Error(e) => {
            message(area, buf, ctx, &format!("Error: {e}"));
            return None;
        }
        LoadState::NotLoaded | LoadState::Loading => {
            message(area, buf, ctx, "Loading...");
            return None;
        }
    };
    let chunks = Layout::vertical([
        Constraint::Length(2),
        Constraint::Length(BODY_LINES),
        Constraint::Min(3),
    ])
    .split(area);
    Paragraph::new(header_lines(feature, ctx)).render(chunks[0], buf);
    render_scrollable_markdown(
        &feature.body,
        chunks[1],
        buf,
        ctx,
        &ScrollableMarkdownModel::default(),
    );
    render_ticket_table(&detail.tickets, chunks[2], buf, ctx);
    let target = QueryTarget::Feature {
        feature_id: detail.feature_id.clone(),
    };
    measure(&detail.tickets, chunks[2], target)
}

/// `id title [status]`, then the roadmap and the ticket rollup.
pub fn header_lines(feature: &Feature, ctx: &TuiContext) -> Vec<Line<'static>> {
    let dim = Style::default().fg(ctx.theme.neutral_content);
    let text = Style::default().fg(ctx.theme.base_content);
    let roadmap = feature.roadmap.clone().unwrap_or_else(|| "none".into());
    vec![
        Line::from(vec![
            Span::styled(
                format!("{} ", feature.id),
                Style::default().fg(ctx.theme.accent),
            ),
            Span::styled(feature.title.clone(), text),
            Span::styled(format!(" [{}]", status_name(feature.status)), dim),
        ]),
        Line::from(vec![
            Span::styled("roadmap: ", dim),
            Span::styled(roadmap, text),
            Span::styled("  tickets o/i/r/v/c: ", dim),
            Span::styled(counts_cell(&feature.ticket_counts), text),
        ]),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{feature, rows};

    fn loaded() -> Model {
        let mut model = Model::initial();
        let cmd = start_fetch(&mut model, "F-1".into());
        assert!(matches!(cmd, Cmd::Batch(ref c) if c.len() == 2));
        let mut f = feature("F-1", Some("R-2"));
        f.body = "Some **body**".into();
        let (model, _) = apply_feature(model, "F-1", Ok(f));
        let q = tickets_query("F-1");
        assert_eq!(q, "feature:F-1 status:all");
        let (model, _) = apply_tickets(model, "F-1", 0, Ok((rows(2), 2)));
        model
    }

    #[test]
    fn stale_answers_are_ignored() {
        let (model, _) = apply_feature(loaded(), "F-9", Ok(feature("F-9", None)));
        let (model, _) = apply_tickets(model, "F-9", 0, Ok((rows(5), 5)));
        let detail = model.feature_detail.unwrap();
        assert_eq!(detail.data.data().unwrap().id, "F-1");
        assert_eq!(detail.tickets.tickets.len(), 2);
    }

    #[test]
    fn enter_opens_the_ticket_and_d_the_description() {
        let (model, _) = handle_nav(loaded(), PlanNav::Navigate { delta: 1 });
        let (model, _) = handle_nav(model, PlanNav::Select);
        assert_eq!(
            model.navigation_model.current_page(),
            &PageId::TicketDetail {
                ticket_id: "t-1".into()
            }
        );
        let (model, _) = handle_nav(loaded(), PlanNav::Description);
        assert!(matches!(
            model.navigation_model.current_page(),
            PageId::TicketBody { body, .. } if body == "Some **body**"
        ));
    }

    #[test]
    fn status_targets_this_feature() {
        let (model, _) = handle_nav(loaded(), PlanNav::Status);
        assert!(matches!(
            model.active_overlay,
            Some(crate::model::ActiveOverlay::StatusPicker { ref id, .. }) if id == "F-1"
        ));
        let (_, cmds) = handle_nav(loaded(), PlanNav::Rank { delta: 1 });
        assert!(cmds.is_empty());
    }

    #[test]
    fn renders_fields_body_and_tickets() {
        let area = Rect::new(0, 0, 90, 16);
        let mut buf = Buffer::empty(area);
        render(area, &mut buf, &TuiContext::default(), &loaded());
        let text = super::super::plan_list::buffer_text(&buf);
        for needle in [
            "F-1 Feature F-1 [backlog]",
            "roadmap: R-2",
            "Some body",
            "t-1",
        ] {
            assert!(text.contains(needle), "{needle} missing in {text}");
        }
    }
}
