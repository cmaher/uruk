//! The Features tab: every feature in rank order with its ticket rollup.

use ratatui::buffer::Buffer;
use ratatui::layout::{Constraint, Rect};
use urukui::api::Feature;

use super::plan_list::{ListPage, counts_cell, id_width, render_list, table};
use crate::cmd::{Cmd, FetchCmd};
use crate::context::TuiContext;
use crate::model::Model;
use crate::navigation::PageId;
use crate::plan::{COMMON_FOOTER, PlanHandler, PlanKind, group_features, reselect, status_name};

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
    order: |m, features| group_features(features, &m.roadmap_list.items),
};

/// The features, and the roadmaps whose tree orders their groups.
pub fn fetch_cmd() -> Cmd {
    Cmd::batch(vec![
        Cmd::Fetch(FetchCmd::Features { roadmap: None }),
        super::roadmaps_list::fetch_cmd(),
    ])
}

/// Regroup loaded features after the roadmaps (their group order) change.
pub fn regroup(model: &mut Model) {
    let list = &mut model.feature_list;
    if list.data.is_loaded() {
        let keep = list.selected_item().map(|f| f.id.clone());
        let features = std::mem::take(&mut list.items);
        list.items = group_features(features, &model.roadmap_list.items);
        list.selected = reselect(&list.items, keep.as_deref(), list.selected);
    }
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
        let items = &list.items;
        let columns = [
            ("ID", id_width(items.iter().map(|f| f.id.as_str()), 8)),
            ("Status", Constraint::Length(13)),
            ("Title", Constraint::Fill(1)),
            (
                "Roadmap",
                id_width(items.iter().filter_map(|f| f.roadmap.as_deref()), 9),
            ),
            ("Tickets o/i/r/v/c", Constraint::Length(18)),
        ];
        table(&columns, items.iter().map(feature_cells).collect())
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{ActiveOverlay, LoadState};
    use crate::msg::{Msg, OverlayMsg, PlanOpMsg};
    use crate::pages::plan_list;
    use crate::plan::PlanNav;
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
        let (model, cmds) = plan_list::handle_nav(loaded(), &PAGE, PlanNav::Rank { delta: 1 });
        assert!(cmds.iter().any(|c| matches!(
            c,
            Cmd::PlanOp { op: PlanOpMsg::Rank { id, rank: Rank::After(other), .. }, .. }
                if id == "F-1" && other == "F-2"
        )));
        assert_eq!(model.feature_list.selected, 2);
        let (model, _) = plan_list::handle_nav(model, &PAGE, PlanNav::Status);
        assert!(matches!(
            model.active_overlay,
            Some(ActiveOverlay::StatusPicker { ref id, .. }) if id == "F-1"
        ));
    }

    #[test]
    fn fetched_features_group_under_the_roadmap_tree() {
        use crate::test_support::roadmap;
        let mut model = Model::initial();
        let roadmaps = vec![roadmap("R-2", None), roadmap("R-1", Some("R-2"))];
        let server = vec![
            feature("F-1", Some("R-1")),
            feature("F-2", None),
            feature("F-3", Some("R-2")),
            feature("F-4", Some("R-1")),
        ];
        let (m, _) = plan_list::apply(Model::initial(), &PAGE, Ok(server.clone()));
        model.feature_list = m.feature_list;
        assert_eq!(
            crate::plan::ids(&model.feature_list.items),
            ["F-1", "F-4", "F-3", "F-2"]
        );
        model.feature_list.selected = 2;
        let (model, _) = super::super::roadmaps_list::apply(model, Ok(roadmaps));
        let ids = crate::plan::ids(&model.feature_list.items);
        assert_eq!(ids, ["F-3", "F-1", "F-4", "F-2"], "R-2 then its child R-1");
        assert_eq!(model.feature_list.selected, 0, "F-3 stays selected");
        assert!(matches!(&fetch_cmd(), Cmd::Batch(c) if c.len() == 2));
    }

    #[test]
    fn select_opens_the_detail_and_errors_before_load_show() {
        let (model, cmds) = plan_list::handle_nav(loaded(), &PAGE, PlanNav::Select);
        assert_eq!(
            model.navigation_model.current_page(),
            &PageId::FeatureDetail {
                feature_id: "F-1".into()
            }
        );
        assert!(!cmds.is_empty());
        let (model, _) = plan_list::apply(Model::initial(), &PAGE, Err("internal: boom".into()));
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
        for needle in ["F-2", "backlog", "R-1", "0/0/4", "o/i/r/v/c"] {
            assert!(text.contains(needle), "{needle} missing in {text}");
        }
    }

    #[test]
    fn long_project_ids_are_not_cut_off() {
        let mut model = loaded();
        model.feature_list.items = vec![feature("minecrafter-F12", Some("minecrafter-R345"))];
        let area = Rect::new(0, 0, 100, 6);
        let mut buf = Buffer::empty(area);
        render(area, &mut buf, &TuiContext::default(), &model);
        let text = super::super::plan_list::buffer_text(&buf);
        assert!(text.contains("minecrafter-F12 backlog"), "{text}");
        assert!(text.contains("minecrafter-R345 0/0/0/0"), "{text}");
    }
}
