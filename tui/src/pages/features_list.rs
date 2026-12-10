//! The Features tab: every feature in rank order with its ticket rollup.

use ratatui::buffer::Buffer;
use ratatui::layout::{Constraint, Rect};
use urukui::api::Feature;

use super::plan_list::{ListPage, counts_cell, render_list, table};
use crate::cmd::{Cmd, FetchCmd};
use crate::context::TuiContext;
use crate::model::Model;
use crate::navigation::PageId;
use crate::plan::{COMMON_FOOTER, PlanHandler, PlanKind, PlanNav, status_name};

pub const HANDLER: PlanHandler = PlanHandler {
    name: "features_list",
    footer: &[
        ("J/K", "Reorder", false),
        ("S", "Status", false),
        ("r", "Refresh", false),
        COMMON_FOOTER[0],
        COMMON_FOOTER[1],
    ],
};

pub const PAGE: ListPage<Feature> = ListPage {
    kind: PlanKind::Feature,
    list: |m| &mut m.feature_list,
    open: |f| PageId::FeatureDetail {
        feature_id: f.id.clone(),
    },
    fetch: fetch_cmd,
};

pub fn fetch_cmd() -> Cmd {
    Cmd::Fetch(FetchCmd::Features { roadmap: None })
}

pub fn start_fetch(model: &mut Model) -> Cmd {
    super::plan_list::start_fetch(model, &PAGE)
}

pub fn apply(model: Model, result: Result<Vec<Feature>, String>) -> (Model, Vec<Cmd>) {
    super::plan_list::apply(model, &PAGE, result)
}

pub fn handle_nav(model: Model, nav: PlanNav) -> (Model, Vec<Cmd>) {
    super::plan_list::handle_nav(model, &PAGE, nav)
}

/// Columns shared with the features table on a roadmap's page.
pub fn feature_cells(f: &Feature) -> Vec<String> {
    vec![
        f.id.clone(),
        status_name(f.status).to_string(),
        f.title.clone(),
        f.roadmap.clone().unwrap_or_default(),
        counts_cell(&f.ticket_counts),
    ]
}

pub fn render(area: Rect, buf: &mut Buffer, ctx: &TuiContext, model: &Model) {
    let list = &model.feature_list;
    render_list(area, buf, ctx, list, "features", || {
        let columns = [
            ("ID", Constraint::Length(8)),
            ("Status", Constraint::Length(13)),
            ("Title", Constraint::Fill(1)),
            ("Roadmap", Constraint::Length(9)),
            ("Tickets o/i/c", Constraint::Length(14)),
        ];
        table(&columns, list.items.iter().map(feature_cells).collect())
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{ActiveOverlay, LoadState};
    use crate::msg::{Msg, OverlayMsg, PlanOpMsg};
    use crate::test_support::feature;
    use urukui::api::Rank;

    fn loaded() -> Model {
        let mut model = Model::initial();
        model.navigation_model.active_tab = crate::navigation::TabId::Features;
        let mut second = feature("F-2", Some("R-1"));
        second.ticket_counts.closed = 4;
        model.feature_list.apply(vec![
            feature("F-1", Some("R-1")),
            feature("F-3", None),
            second,
        ]);
        model
    }

    #[test]
    fn rank_targets_the_next_sibling_and_status_opens_the_picker() {
        let (model, cmds) = handle_nav(loaded(), PlanNav::Rank { delta: 1 });
        assert!(cmds.iter().any(|c| matches!(
            c,
            Cmd::PlanOp { op: PlanOpMsg::Rank { id, rank: Rank::After(other), .. }, .. }
                if id == "F-1" && other == "F-2"
        )));
        assert_eq!(model.feature_list.selected, 2);
        let (model, _) = handle_nav(model, PlanNav::Status);
        assert!(matches!(
            model.active_overlay,
            Some(ActiveOverlay::StatusPicker { ref id, .. }) if id == "F-1"
        ));
    }

    #[test]
    fn select_opens_the_detail_and_errors_before_load_show() {
        let (model, cmds) = handle_nav(loaded(), PlanNav::Select);
        assert_eq!(
            model.navigation_model.current_page(),
            &PageId::FeatureDetail {
                feature_id: "F-1".into()
            }
        );
        assert!(!cmds.is_empty());
        let (model, _) = apply(Model::initial(), Err("internal: boom".into()));
        assert!(matches!(model.feature_list.data, LoadState::Error(_)));
        assert!(model.banner.is_some());
    }

    #[test]
    fn ticket_goto_feature_opens_its_detail() {
        let target = crate::msg::GotoTarget {
            label: "Feature F-4".into(),
            screen: "feature".into(),
            id: "F-4".into(),
        };
        let msg = Msg::Overlay(OverlayMsg::GotoSelected(target));
        let (model, cmds) = crate::update::update(Model::initial(), msg);
        assert_eq!(
            model.navigation_model.current_page(),
            &PageId::FeatureDetail {
                feature_id: "F-4".into()
            }
        );
        assert!(!cmds.is_empty());
    }

    #[test]
    fn renders_rows_with_rollups() {
        let area = Rect::new(0, 0, 90, 6);
        let mut buf = Buffer::empty(area);
        render(area, &mut buf, &TuiContext::default(), &loaded());
        let text = super::super::plan_list::buffer_text(&buf);
        for needle in ["F-2", "backlog", "R-1", "0/0/4"] {
            assert!(text.contains(needle), "{needle} missing in {text}");
        }
    }
}
