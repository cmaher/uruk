//! Rendering of the ticket detail page: the ticket's fields, meta, edges,
//! latest activity, a body preview and the children table.

use crate::components::scrollable_markdown::markdown_colors;
use crate::markdown::render_markdown;
use ratatui::buffer::Buffer;
use ratatui::layout::{Constraint, Layout, Rect};
use ratatui::style::Style;
use ratatui::text::{Line, Span};
use ratatui::widgets::{Paragraph, Widget};
use urukui::api::{EdgeDirection, EdgeKind, Ticket, TicketDetail, TicketStatus};

use crate::components::ticket_table::{measure, render_ticket_table};
use crate::components::type_menu::type_name;
use crate::context::TuiContext;
use crate::model::{LoadState, Model, TicketDetailData, TicketDetailModel};
use crate::msg::{Msg, QueryTarget};

/// Render the ticket detail page into the given content area. Returns the
/// children table's resize when its page size does not fit.
pub fn render_ticket_detail(
    area: Rect,
    buf: &mut Buffer,
    ctx: &TuiContext,
    model: &Model,
) -> Option<Msg> {
    let Some(ref detail_model) = model.ticket_detail else {
        render_message(area, buf, ctx, "No ticket selected");
        return None;
    };

    match &detail_model.data {
        LoadState::NotLoaded | LoadState::Loading => {
            render_message(area, buf, ctx, "Loading...");
            None
        }
        LoadState::Error(msg) => {
            render_message(area, buf, ctx, &format!("Error: {msg}"));
            None
        }
        LoadState::Loaded(data) => render_loaded_detail(area, buf, ctx, detail_model, data),
    }
}

/// Header, field lines, body preview, then the children table.
fn render_loaded_detail(
    area: Rect,
    buf: &mut Buffer,
    ctx: &TuiContext,
    detail_model: &TicketDetailModel,
    data: &TicketDetailData,
) -> Option<Msg> {
    let detail = &data.detail;
    let mut info = vec![fields_line(&detail.ticket, ctx)];
    info.extend(super::held_by::held_by_line(&detail.ticket, ctx));
    info.extend(meta_line(detail, ctx));
    info.extend(edges_line(detail, ctx));
    info.extend(latest_activity_line(detail, ctx));

    let chunks = Layout::vertical([
        Constraint::Length(1),
        Constraint::Length(info.len() as u16),
        Constraint::Length(5), // body preview (4 lines + 1 for "...")
        Constraint::Min(3),
    ])
    .split(area);

    render_ticket_header(&detail.ticket, chunks[0], buf, ctx);
    Paragraph::new(info).render(chunks[1], buf);
    render_body_preview(&detail.ticket.body, chunks[2], buf, ctx);

    let table = &detail_model.children_table;
    if table.tickets.is_empty() {
        render_message(chunks[3], buf, ctx, "No children");
    } else {
        render_ticket_table(table, chunks[3], buf, ctx);
    }
    let target = QueryTarget::Children {
        ticket_id: detail_model.ticket_id.clone(),
    };
    measure(table, chunks[3], target)
}

pub(super) fn status_label(status: TicketStatus) -> &'static str {
    match status {
        TicketStatus::Open => "○ Open",
        TicketStatus::InProgress => "◐ In progress",
        TicketStatus::InReview => "◑ In review",
        TicketStatus::ToVerify => "◒ To verify",
        TicketStatus::Closed => "● Closed",
        TicketStatus::Unknown => "? Unknown",
    }
}

/// `key: value` pairs, keys dimmed.
fn pairs_line(pairs: Vec<(String, String)>, ctx: &TuiContext) -> Line<'static> {
    let key_style = Style::default().fg(ctx.theme.neutral_content);
    let value_style = Style::default().fg(ctx.theme.base_content);
    let mut spans = Vec::new();
    for (i, (k, v)) in pairs.into_iter().enumerate() {
        if i > 0 {
            spans.push(Span::raw("  "));
        }
        spans.push(Span::styled(format!("{k}: "), key_style));
        spans.push(Span::styled(v, value_style));
    }
    Line::from(spans)
}

/// Project, type, priority, and whichever of parent, feature, branch are set.
fn fields_line(t: &Ticket, ctx: &TuiContext) -> Line<'static> {
    let mut pairs = vec![
        ("project".to_string(), t.project.clone()),
        ("type".to_string(), type_name(t.ticket_type).to_string()),
        ("priority".to_string(), format!("P{}", t.priority)),
    ];
    for (key, value) in [
        ("parent", &t.parent),
        ("feature", &t.feature),
        ("branch", &t.branch),
    ] {
        if let Some(v) = value {
            pairs.push((key.to_string(), v.clone()));
        }
    }
    pairs_line(pairs, ctx)
}

fn meta_line(detail: &TicketDetail, ctx: &TuiContext) -> Option<Line<'static>> {
    let pairs: Vec<_> = detail
        .meta
        .iter()
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    (!pairs.is_empty()).then(|| pairs_line(pairs, ctx))
}

/// How an edge reads from this ticket's side.
pub fn edge_label(kind: EdgeKind, direction: EdgeDirection) -> &'static str {
    match (kind, direction) {
        (EdgeKind::Blocks, EdgeDirection::Outgoing) => "blocks",
        (EdgeKind::Blocks, _) => "blocked by",
        (EdgeKind::RelatesTo, _) => "relates to",
        (EdgeKind::Unknown, _) => "linked to",
    }
}

fn edges_line(detail: &TicketDetail, ctx: &TuiContext) -> Option<Line<'static>> {
    let pairs: Vec<_> = detail
        .edges
        .iter()
        .map(|e| (edge_label(e.kind, e.direction).to_string(), e.other.clone()))
        .collect();
    (!pairs.is_empty()).then(|| pairs_line(pairs, ctx))
}

fn latest_activity_line(detail: &TicketDetail, ctx: &TuiContext) -> Option<Line<'static>> {
    let latest = detail.activities.last()?;
    let pairs = vec![(
        format!("activity ({})", detail.activities.len()),
        format!("{}: {}", latest.author, latest.message),
    )];
    Some(pairs_line(pairs, ctx))
}

/// Render the ticket header: ID, title (truncated) and status.
fn render_ticket_header(ticket: &Ticket, area: Rect, buf: &mut Buffer, ctx: &TuiContext) {
    let id_part = format!("{} ", ticket.id);
    let status_part = format!(" [{}]", status_label(ticket.status));
    let title_budget = (area.width as usize)
        .saturating_sub(id_part.chars().count() + status_part.chars().count())
        .max(1);
    let line = Line::from(vec![
        Span::styled(id_part, Style::default().fg(ctx.theme.accent)),
        Span::styled(
            truncate_title(&ticket.title, title_budget),
            Style::default().fg(ctx.theme.base_content),
        ),
        Span::styled(status_part, Style::default().fg(ctx.theme.neutral_content)),
    ]);
    Paragraph::new(line).render(area, buf);
}

/// Truncate a title to fit within the given budget.
fn truncate_title(title: &str, budget: usize) -> String {
    if title.chars().count() > budget {
        let s: String = title.chars().take(budget.saturating_sub(1)).collect();
        format!("{s}\u{2026}")
    } else {
        title.to_string()
    }
}

/// Render the body preview: up to 4 rendered markdown lines, with "..." if truncated.
fn render_body_preview(body: &str, area: Rect, buf: &mut Buffer, ctx: &TuiContext) {
    const MAX_LINES: usize = 4;

    let colors = markdown_colors(ctx, ctx.theme.warning, ctx.theme.secondary);
    let all_lines = render_markdown(body, area.width as usize, &colors);
    let truncated = all_lines.len() > MAX_LINES;
    let preview_lines: Vec<Line<'static>> = all_lines.into_iter().take(MAX_LINES).collect();

    let style = Style::default()
        .fg(ctx.theme.base_content)
        .bg(ctx.theme.base_100);
    Paragraph::new(preview_lines).style(style).render(area, buf);

    if truncated && area.height > MAX_LINES as u16 {
        let dots_y = area.y + MAX_LINES as u16;
        let dots_style = Style::default()
            .fg(ctx.theme.neutral_content)
            .bg(ctx.theme.base_100);
        Paragraph::new(Line::raw("...")).style(dots_style).render(
            Rect {
                x: area.x,
                y: dots_y,
                width: area.width,
                height: 1,
            },
            buf,
        );
    }
}

/// Render a centered message for loading/error/empty states.
fn render_message(area: Rect, buf: &mut Buffer, ctx: &TuiContext, msg: &str) {
    let style = Style::default()
        .fg(ctx.theme.base_content)
        .bg(ctx.theme.base_100);
    Paragraph::new(Line::raw(msg))
        .style(style)
        .render(area, buf);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn truncate_title_short_unchanged() {
        assert_eq!(truncate_title("Hello", 10), "Hello");
    }

    #[test]
    fn truncate_title_long_gets_ellipsis() {
        let result = truncate_title("Very long title here", 10);
        assert!(result.ends_with('\u{2026}'));
        assert!(result.chars().count() <= 10);
    }

    #[test]
    fn edges_read_from_this_tickets_side() {
        assert_eq!(
            edge_label(EdgeKind::Blocks, EdgeDirection::Outgoing),
            "blocks"
        );
        assert_eq!(
            edge_label(EdgeKind::Blocks, EdgeDirection::Incoming),
            "blocked by"
        );
        assert_eq!(
            edge_label(EdgeKind::RelatesTo, EdgeDirection::Incoming),
            "relates to"
        );
    }

    #[test]
    fn renders_fields_meta_edges_and_activity() {
        let mut detail = crate::test_support::detail("p-1", "proj");
        detail.ticket.feature = Some("F-2".into());
        detail.meta.insert("ref".into(), "https://x".into());
        detail.edges.push(urukui::api::Edge {
            kind: EdgeKind::Blocks,
            direction: EdgeDirection::Incoming,
            other: "p-9".into(),
        });
        detail.activities.push(urukui::api::Activity {
            timestamp: String::new(),
            author: "cli".into(),
            message: "started".into(),
            meta: Default::default(),
        });
        let mut model = Model::initial();
        model.ticket_detail = Some(crate::model::TicketDetailModel {
            ticket_id: "p-1".into(),
            data: LoadState::Loaded(TicketDetailData { detail }),
            activities: LoadState::NotLoaded,
            children_table: crate::model::TicketTableModel::empty(),
            show_closed: true,
        });
        let area = Rect::new(0, 0, 100, 14);
        let mut buf = Buffer::empty(area);
        render_ticket_detail(area, &mut buf, &TuiContext::default(), &model);
        let text: String = (0..area.height)
            .map(|y| {
                (0..area.width)
                    .map(|x| buf[(x, y)].symbol())
                    .collect::<String>()
                    + "\n"
            })
            .collect();
        for needle in [
            "p-1 Parent [○ Open]",
            "project: proj",
            "type: task",
            "feature: F-2",
            "ref: https://x",
            "blocked by: p-9",
            "cli: started",
            "No children",
        ] {
            assert!(text.contains(needle), "{needle} missing in\n{text}");
        }
    }
}
