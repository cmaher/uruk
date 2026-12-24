//! A roadmap's detail page: its fields, body, then one table of its child
//! roadmaps followed by its features (each section in rank order).

use ratatui::buffer::Buffer;
use ratatui::layout::{Constraint, Layout, Rect};
use ratatui::style::Style;
use ratatui::text::{Line, Span};
use ratatui::widgets::{Paragraph, Widget};
use urukui::api::{Feature, Roadmap};

use super::plan_list::{
    counts_cell, id_width, message, push, rank, show_error, status_picker, table,
};
use super::roadmaps_list::features_cell;
use crate::cmd::{Cmd, FetchCmd};
use crate::components::scrollable_markdown::render_scrollable_markdown;
use crate::context::TuiContext;
use crate::model::{LoadState, Model, RoadmapDetailModel, RoadmapRow, ScrollableMarkdownModel};
use crate::navigation::PageId;
use crate::plan::{
    COMMON_FOOTER, PlanHandler, PlanItem, PlanKind, PlanNav, position, rank_request, status_name,
};

pub const HANDLER: PlanHandler = PlanHandler {
    name: "roadmap_detail",
    footer: &[
        ("J/K", "Reorder", false),
        ("S", "Status", false),
        ("d", "Description", false),
        ("r", "Refresh", false),
        COMMON_FOOTER[0],
        COMMON_FOOTER[1],
    ],
};

/// Lines of body shown on the page; `d` shows all of it.
const BODY_LINES: u16 = 6;

/// Page init: a fresh model for `roadmap_id` and its fetches.
pub fn start_fetch(model: &mut Model, roadmap_id: String) -> Cmd {
    model.roadmap_detail = Some(RoadmapDetailModel {
        roadmap_id,
        data: LoadState::Loading,
        children: vec![],
        features: vec![],
        selected: 0,
    });
    fetch_cmd(model)
}

/// The roadmap, its child roadmaps and its features.
pub fn fetch_cmd(model: &Model) -> Cmd {
    let Some(detail) = &model.roadmap_detail else {
        return Cmd::None;
    };
    let id = &detail.roadmap_id;
    Cmd::batch(vec![
        Cmd::Fetch(FetchCmd::Roadmap { id: id.clone() }),
        Cmd::Fetch(FetchCmd::Roadmaps {
            parent: Some(id.clone()),
        }),
        Cmd::Fetch(FetchCmd::Features {
            roadmap: Some(id.clone()),
        }),
    ])
}

/// The detail model when it shows `id`; answers for another roadmap are stale.
fn showing<'a>(model: &'a mut Model, id: &str) -> Option<&'a mut RoadmapDetailModel> {
    model.roadmap_detail.as_mut().filter(|d| d.roadmap_id == id)
}

pub fn apply_roadmap(
    mut model: Model,
    id: &str,
    result: Result<Roadmap, String>,
) -> (Model, Vec<Cmd>) {
    let Some(detail) = showing(&mut model, id) else {
        return (model, vec![]);
    };
    match result {
        Ok(roadmap) => detail.data = LoadState::Loaded(roadmap),
        Err(e) if !detail.data.is_loaded() => detail.data = LoadState::Error(e),
        Err(e) => return show_error(model, e),
    }
    (model, vec![])
}

pub fn apply_children(
    mut model: Model,
    id: &str,
    result: Result<Vec<Roadmap>, String>,
) -> (Model, Vec<Cmd>) {
    let Some(detail) = showing(&mut model, id) else {
        return (model, vec![]);
    };
    match result {
        Ok(children) => {
            let keep = selected_id(detail);
            detail.children = children;
            reselect(detail, keep);
            (model, vec![])
        }
        Err(e) => show_error(model, e),
    }
}

pub fn apply_features(
    mut model: Model,
    id: &str,
    result: Result<Vec<Feature>, String>,
) -> (Model, Vec<Cmd>) {
    let Some(detail) = showing(&mut model, id) else {
        return (model, vec![]);
    };
    match result {
        Ok(features) => {
            let keep = selected_id(detail);
            detail.features = features;
            reselect(detail, keep);
            (model, vec![])
        }
        Err(e) => show_error(model, e),
    }
}

fn selected_id(detail: &RoadmapDetailModel) -> Option<String> {
    detail.selected_row().map(|row| match row {
        RoadmapRow::Roadmap(r) => r.id.clone(),
        RoadmapRow::Feature(f) => f.id.clone(),
    })
}

/// Keep `keep` selected when it is still shown, else clamp the selection.
fn reselect(detail: &mut RoadmapDetailModel, keep: Option<String>) {
    let offset = detail.children.len();
    let found = keep.and_then(|id| {
        position(&detail.children, &id)
            .or_else(|| position(&detail.features, &id).map(|i| offset + i))
    });
    detail.selected =
        found.unwrap_or_else(|| detail.selected.min(detail.row_count().saturating_sub(1)));
}

pub fn handle_nav(mut model: Model, nav: PlanNav) -> (Model, Vec<Cmd>) {
    if nav == PlanNav::Refresh {
        let cmd = fetch_cmd(&model);
        return (model, vec![cmd]);
    }
    let Some(detail) = model.roadmap_detail.as_mut() else {
        return (model, vec![]);
    };
    match nav {
        PlanNav::Navigate { delta } => {
            detail.selected = crate::plan::step(detail.selected, detail.row_count(), delta);
            (model, vec![])
        }
        PlanNav::Select => {
            let page = match detail.selected_row() {
                Some(RoadmapRow::Roadmap(r)) => PageId::RoadmapDetail {
                    roadmap_id: r.id.clone(),
                },
                Some(RoadmapRow::Feature(f)) => PageId::FeatureDetail {
                    feature_id: f.id.clone(),
                },
                None => return (model, vec![]),
            };
            push(model, page)
        }
        PlanNav::Rank { delta } => {
            let offset = detail.children.len();
            let (kind, request) = if detail.selected < offset {
                let request = rank_request(&detail.children, detail.selected, delta);
                (PlanKind::Roadmap, request)
            } else {
                let request = rank_request(&detail.features, detail.selected - offset, delta);
                (PlanKind::Feature, request)
            };
            rank(model, kind, request)
        }
        PlanNav::Status => match &detail.data {
            LoadState::Loaded(r) => {
                let msg = status_picker(PlanKind::Roadmap, r.id(), r.status);
                crate::update::update(model, msg)
            }
            _ => (model, vec![]),
        },
        PlanNav::Description => match &detail.data {
            LoadState::Loaded(r) => {
                let page = PageId::TicketBody {
                    ticket_id: r.id.clone(),
                    title: r.title.clone(),
                    body: r.body.clone(),
                };
                push(model, page)
            }
            _ => (model, vec![]),
        },
        PlanNav::PageLeft | PlanNav::PageRight | PlanNav::Refresh => (model, vec![]),
    }
}

pub fn render(area: Rect, buf: &mut Buffer, ctx: &TuiContext, model: &Model) {
    let Some(detail) = &model.roadmap_detail else {
        return message(area, buf, ctx, "No roadmap selected");
    };
    let roadmap = match &detail.data {
        LoadState::Loaded(r) => r,
        LoadState::Error(e) => return message(area, buf, ctx, &format!("Error: {e}")),
        LoadState::NotLoaded | LoadState::Loading => return message(area, buf, ctx, "Loading..."),
    };
    let chunks = Layout::vertical([
        Constraint::Length(2),
        Constraint::Length(BODY_LINES),
        Constraint::Min(3),
    ])
    .split(area);
    Paragraph::new(header_lines(roadmap, ctx)).render(chunks[0], buf);
    let scroll = ScrollableMarkdownModel::default();
    render_scrollable_markdown(&roadmap.body, chunks[1], buf, ctx, &scroll);
    if detail.row_count() == 0 {
        return message(chunks[2], buf, ctx, "No child roadmaps or features");
    }
    let rows = detail
        .children
        .iter()
        .map(|r| {
            row(
                "roadmap",
                r,
                features_cell(&r.feature_counts),
                &r.ticket_counts,
            )
        })
        .chain(
            detail
                .features
                .iter()
                .map(|f| row("feature", f, String::new(), &f.ticket_counts)),
        )
        .collect();
    let children = detail.children.iter().map(PlanItem::id);
    let ids = children.chain(detail.features.iter().map(PlanItem::id));
    let columns = [
        ("Kind", Constraint::Length(8)),
        ("ID", id_width(ids, 8)),
        ("Status", Constraint::Length(13)),
        ("Title", Constraint::Fill(1)),
        ("Features", Constraint::Length(9)),
        ("Tickets o/i/r/v/c", Constraint::Length(18)),
    ];
    let mut table = table(&columns, rows);
    table.selected = Some(detail.selected);
    table.render(chunks[2], buf, ctx);
}

fn row<T: PlanItem>(
    kind: &str,
    item: &T,
    features: String,
    tickets: &urukui::api::TicketCounts,
) -> Vec<String> {
    vec![
        kind.to_string(),
        item.id().to_string(),
        status_name(item.status()).to_string(),
        item.title().to_string(),
        features,
        counts_cell(tickets),
    ]
}

/// `id title [status]`, then the parent and the rollups.
fn header_lines(roadmap: &Roadmap, ctx: &TuiContext) -> Vec<Line<'static>> {
    let dim = Style::default().fg(ctx.theme.neutral_content);
    let text = Style::default().fg(ctx.theme.base_content);
    let parent = roadmap.parent.clone().unwrap_or_else(|| "none".into());
    let id = Span::styled(
        format!("{} ", roadmap.id),
        Style::default().fg(ctx.theme.accent),
    );
    vec![
        Line::from(vec![
            id,
            Span::styled(roadmap.title.clone(), text),
            Span::styled(format!(" [{}]", status_name(roadmap.status)), dim),
        ]),
        Line::from(vec![
            Span::styled("parent: ", dim),
            Span::styled(parent, text),
            Span::styled("  features done: ", dim),
            Span::styled(features_cell(&roadmap.feature_counts), text),
            Span::styled("  tickets o/i/r/v/c: ", dim),
            Span::styled(counts_cell(&roadmap.ticket_counts), text),
        ]),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::msg::PlanOpMsg;
    use crate::test_support::{feature, roadmap};
    use urukui::api::Rank;

    fn loaded() -> Model {
        let mut model = Model::initial();
        model.navigation_model.active_tab = crate::navigation::TabId::Roadmaps;
        let mut nav = std::mem::replace(
            &mut model.navigation_model,
            crate::navigation::NavigationModel::initial(),
        );
        nav.active_tab = crate::navigation::TabId::Roadmaps;
        let cmds = nav.push(
            PageId::RoadmapDetail {
                roadmap_id: "R-1".into(),
            },
            &mut model,
        );
        model.navigation_model = nav;
        assert!(matches!(cmds[0], Cmd::Batch(ref c) if c.len() == 3));
        let (model, _) = apply_roadmap(model, "R-1", Ok(roadmap("R-1", None)));
        let kids = vec![roadmap("R-2", Some("R-1")), roadmap("R-3", Some("R-1"))];
        let (model, _) = apply_children(model, "R-1", Ok(kids));
        let feats = vec![feature("F-1", Some("R-1")), feature("F-2", Some("R-1"))];
        let (model, _) = apply_features(model, "R-1", Ok(feats));
        model
    }

    fn select(model: Model, row: usize) -> Model {
        (0..row).fold(model, |m, _| {
            handle_nav(m, PlanNav::Navigate { delta: 1 }).0
        })
    }

    fn sent_rank(cmds: &[Cmd]) -> Option<(PlanKind, String, Rank)> {
        cmds.iter().find_map(|c| match c {
            Cmd::PlanOp {
                op: PlanOpMsg::Rank { kind, id, rank },
                ..
            } => Some((*kind, id.clone(), rank.clone())),
            _ => None,
        })
    }

    #[test]
    fn rank_stays_within_each_section() {
        let (model, cmds) = handle_nav(select(loaded(), 1), PlanNav::Rank { delta: 1 });
        assert_eq!(sent_rank(&cmds), None, "last child roadmap");
        let (model, cmds) = handle_nav(select(model, 1), PlanNav::Rank { delta: -1 });
        assert_eq!(sent_rank(&cmds), None, "first feature");
        let (model, cmds) = handle_nav(model, PlanNav::Rank { delta: 1 });
        assert_eq!(
            sent_rank(&cmds),
            Some((PlanKind::Feature, "F-1".into(), Rank::After("F-2".into())))
        );
        let detail = model.roadmap_detail.as_ref().unwrap();
        assert_eq!(crate::plan::ids(&detail.features), ["F-2", "F-1"]);
        assert_eq!(detail.selected, 3, "selection follows");
        let (model, cmds) = handle_nav(select(loaded(), 1), PlanNav::Rank { delta: -1 });
        assert_eq!(
            sent_rank(&cmds),
            Some((PlanKind::Roadmap, "R-3".into(), Rank::Before("R-2".into())))
        );
        let detail = model.roadmap_detail.unwrap();
        assert_eq!(crate::plan::ids(&detail.children), ["R-3", "R-2"]);
        assert_eq!(detail.selected, 0);
    }

    #[test]
    fn enter_opens_a_child_roadmap_or_a_feature() {
        let (model, _) = handle_nav(loaded(), PlanNav::Select);
        assert_eq!(
            model.navigation_model.current_page(),
            &PageId::RoadmapDetail {
                roadmap_id: "R-2".into()
            }
        );
        let (model, _) = handle_nav(select(loaded(), 3), PlanNav::Select);
        assert_eq!(
            model.navigation_model.current_page(),
            &PageId::FeatureDetail {
                feature_id: "F-2".into()
            }
        );
    }

    #[test]
    fn refetched_rows_keep_the_selection_and_stale_rows_are_ignored() {
        let model = select(loaded(), 2);
        let kids = vec![roadmap("R-2", Some("R-1"))];
        let (model, _) = apply_children(model, "R-1", Ok(kids));
        assert_eq!(model.roadmap_detail.as_ref().unwrap().selected, 1, "F-1");
        let (model, _) = apply_features(model, "R-9", Ok(vec![]));
        assert_eq!(model.roadmap_detail.unwrap().features.len(), 2);
    }

    #[test]
    fn status_targets_this_roadmap_and_renders_both_sections() {
        let (model, _) = handle_nav(loaded(), PlanNav::Status);
        assert!(matches!(
            model.active_overlay,
            Some(crate::model::ActiveOverlay::StatusPicker { kind: PlanKind::Roadmap, ref id, .. })
                if id == "R-1"
        ));
        let area = Rect::new(0, 0, 100, 16);
        let mut buf = Buffer::empty(area);
        render(area, &mut buf, &TuiContext::default(), &loaded());
        let text = super::super::plan_list::buffer_text(&buf);
        for needle in ["R-1 Roadmap R-1 [backlog]", "parent: none", "R-3", "F-2"] {
            assert!(text.contains(needle), "{needle} missing in {text}");
        }
    }

    #[test]
    fn long_project_ids_are_not_cut_off() {
        let kids = vec![roadmap("minecrafter-R12", Some("R-1"))];
        let (model, _) = apply_children(loaded(), "R-1", Ok(kids));
        let feats = vec![feature("minecrafter-F345", Some("R-1"))];
        let (model, _) = apply_features(model, "R-1", Ok(feats));
        let area = Rect::new(0, 0, 100, 16);
        let mut buf = Buffer::empty(area);
        render(area, &mut buf, &TuiContext::default(), &model);
        let text = super::super::plan_list::buffer_text(&buf);
        assert!(text.contains("minecrafter-R12  backlog"), "{text}");
        assert!(text.contains("minecrafter-F345 backlog"), "{text}");
    }
}
