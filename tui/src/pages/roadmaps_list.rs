//! The Roadmaps tab: every roadmap in rank order with its feature and
//! ticket rollups.

use ratatui::buffer::Buffer;
use ratatui::layout::{Constraint, Rect};
use urukui::api::{FeatureCounts, Roadmap};

use super::plan_list::{ListPage, counts_cell, render_list, table};
use crate::cmd::{Cmd, FetchCmd};
use crate::context::TuiContext;
use crate::model::Model;
use crate::navigation::PageId;
use crate::plan::{PlanKind, PlanNav, roadmap_depth, roadmap_tree, status_name};

/// Same keys as the Features tab.
pub const HANDLER: crate::plan::PlanHandler = crate::plan::PlanHandler {
    name: "roadmaps_list",
    footer: super::features_list::HANDLER.footer,
};

pub const PAGE: ListPage<Roadmap> = ListPage {
    kind: PlanKind::Roadmap,
    list: |m| &mut m.roadmap_list,
    open: |r| PageId::RoadmapDetail {
        roadmap_id: r.id.clone(),
    },
    fetch: fetch_cmd,
    order: |_, roadmaps| roadmap_tree(roadmaps),
};

pub fn fetch_cmd() -> Cmd {
    Cmd::Fetch(FetchCmd::Roadmaps { parent: None })
}

pub fn start_fetch(model: &mut Model) -> Cmd {
    super::plan_list::start_fetch(model, &PAGE)
}

/// Apply the roadmaps, then regroup the features (ordered by this tree).
pub fn apply(model: Model, result: Result<Vec<Roadmap>, String>) -> (Model, Vec<Cmd>) {
    let (mut model, cmds) = super::plan_list::apply(model, &PAGE, result);
    super::features_list::regroup(&mut model);
    (model, cmds)
}

pub fn handle_nav(model: Model, nav: PlanNav) -> (Model, Vec<Cmd>) {
    super::plan_list::handle_nav(model, &PAGE, nav)
}

/// `completed/total` features.
pub fn features_cell(c: &FeatureCounts) -> String {
    let total = c.backlog + c.planned + c.in_progress + c.completed + c.canceled;
    format!("{}/{total}", c.completed)
}

/// One row; the title is indented two spaces per tree level.
fn roadmap_cells(r: &Roadmap, depth: usize) -> Vec<String> {
    vec![
        r.id.clone(),
        status_name(r.status).to_string(),
        format!("{}{}", "  ".repeat(depth), r.title),
        r.parent.clone().unwrap_or_default(),
        features_cell(&r.feature_counts),
        counts_cell(&r.ticket_counts),
    ]
}

pub fn render(area: Rect, buf: &mut Buffer, ctx: &TuiContext, model: &Model) {
    let list = &model.roadmap_list;
    render_list(area, buf, ctx, list, "roadmaps", || {
        let columns = [
            ("ID", Constraint::Length(8)),
            ("Status", Constraint::Length(13)),
            ("Title", Constraint::Fill(1)),
            ("Parent", Constraint::Length(8)),
            ("Features", Constraint::Length(9)),
            ("Tickets o/i/c", Constraint::Length(14)),
        ];
        let rows = list.items.iter().enumerate();
        let rows = rows.map(|(i, r)| roadmap_cells(r, roadmap_depth(&list.items, i)));
        table(&columns, rows.collect())
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::msg::PlanOpMsg;
    use crate::test_support::roadmap;
    use urukui::api::Rank;

    fn loaded() -> Model {
        let mut model = Model::initial();
        model.navigation_model.active_tab = crate::navigation::TabId::Roadmaps;
        let mut child = roadmap("R-2", Some("R-1"));
        child.feature_counts.completed = 1;
        child.feature_counts.planned = 2;
        // Server order (rank, id) puts the child between the top levels.
        let server = vec![roadmap("R-3", None), child, roadmap("R-1", None)];
        apply(model, Ok(server)).0
    }

    #[test]
    fn rank_moves_among_top_level_roadmaps_and_enter_opens_one() {
        let (model, cmds) = handle_nav(loaded(), PlanNav::Rank { delta: 1 });
        assert!(cmds.iter().any(|c| matches!(
            c,
            Cmd::PlanOp { op: PlanOpMsg::Rank { kind: PlanKind::Roadmap, id, rank: Rank::After(other) }, .. }
                if id == "R-1" && other == "R-3"
        )));
        let ids = crate::plan::ids(&model.roadmap_list.items);
        assert_eq!(ids, ["R-3", "R-1", "R-2"], "R-1 moves with its child");
        assert_eq!(model.roadmap_list.selected, 1);
        let (model, _) = handle_nav(model, PlanNav::Select);
        assert_eq!(
            model.navigation_model.current_page(),
            &PageId::RoadmapDetail {
                roadmap_id: "R-1".into()
            }
        );
    }

    #[test]
    fn renders_parent_and_rollups() {
        let area = Rect::new(0, 0, 100, 6);
        let mut buf = Buffer::empty(area);
        render(area, &mut buf, &TuiContext::default(), &loaded());
        let text = super::super::plan_list::buffer_text(&buf);
        for needle in ["  Roadmap R-2", "R-1", "1/3", "0/0/0", "3 roadmaps"] {
            assert!(text.contains(needle), "{needle} missing in {text}");
        }
    }
}
