//! The Features tab: every feature in rank order with its ticket rollup.

use ratatui::buffer::Buffer;
use ratatui::layout::{Constraint, Rect};
use urukui::api::{Feature, TicketCounts};

use crate::cmd::{Cmd, FetchCmd};
use crate::components::ThemedTable;
use crate::components::banner::BannerVariant;
use crate::context::TuiContext;
use crate::model::{LoadState, Model};
use crate::msg::{Msg, OverlayMsg, PlanOpMsg};
use crate::navigation::PageId;
use crate::plan::{COMMON_FOOTER, PlanHandler, PlanKind, PlanNav, rank_request, status_name};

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

pub fn fetch_cmd() -> Cmd {
    Cmd::Fetch(FetchCmd::Features)
}

/// Page init: refetch, keeping the rows on screen once loaded.
pub fn start_fetch(model: &mut Model) -> Cmd {
    if !model.feature_list.data.is_loaded() {
        model.feature_list.data = LoadState::Loading;
    }
    fetch_cmd()
}

pub fn apply(mut model: Model, result: Result<Vec<Feature>, String>) -> (Model, Vec<Cmd>) {
    match result {
        Ok(features) => {
            model.feature_list.apply(features);
            (model, vec![])
        }
        Err(message) => {
            if !model.feature_list.data.is_loaded() {
                model.feature_list.data = LoadState::Error(message.clone());
            }
            show_error(model, message)
        }
    }
}

pub fn show_error(model: Model, message: String) -> (Model, Vec<Cmd>) {
    let variant = BannerVariant::Error;
    crate::update::update(model, Msg::BannerShow { message, variant })
}

pub fn handle_nav(mut model: Model, nav: PlanNav) -> (Model, Vec<Cmd>) {
    let list = &mut model.feature_list;
    match nav {
        PlanNav::Navigate { delta } => {
            list.navigate(delta);
            (model, vec![])
        }
        PlanNav::Refresh => (model, vec![fetch_cmd()]),
        PlanNav::Select => match list.selected_item() {
            Some(f) => {
                let page = PageId::FeatureDetail {
                    feature_id: f.id.clone(),
                };
                push(model, page)
            }
            None => (model, vec![]),
        },
        PlanNav::Status => match list.selected_item() {
            Some(f) => {
                let msg = status_picker(PlanKind::Feature, &f.id, f.status);
                crate::update::update(model, msg)
            }
            None => (model, vec![]),
        },
        PlanNav::Rank { delta } => match rank_request(&list.items, list.selected, delta) {
            Some((id, rank)) => {
                let kind = PlanKind::Feature;
                crate::update::update(model, Msg::PlanOp(PlanOpMsg::Rank { kind, id, rank }))
            }
            None => (model, vec![]),
        },
        PlanNav::PageLeft | PlanNav::PageRight | PlanNav::Description => (model, vec![]),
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

pub fn status_picker(kind: PlanKind, id: &str, current: urukui::api::PlanStatus) -> Msg {
    Msg::Overlay(OverlayMsg::OpenStatusPicker {
        kind,
        id: id.to_string(),
        current,
    })
}

/// `open/in progress/closed` ticket counts.
pub fn counts_cell(c: &TicketCounts) -> String {
    format!("{}/{}/{}", c.open, c.in_progress, c.closed)
}

pub fn render(area: Rect, buf: &mut Buffer, ctx: &TuiContext, model: &Model) {
    let list = &model.feature_list;
    match &list.data {
        LoadState::Loaded(()) if list.items.is_empty() => message(area, buf, ctx, "No features"),
        LoadState::Loaded(()) => {
            let rows = list
                .items
                .iter()
                .map(|f| {
                    vec![
                        f.id.clone(),
                        status_name(f.status).to_string(),
                        f.title.clone(),
                        f.roadmap.clone().unwrap_or_default(),
                        counts_cell(&f.ticket_counts),
                    ]
                })
                .collect();
            ThemedTable {
                headers: vec!["ID", "Status", "Title", "Roadmap", "Tickets o/i/c"],
                rows,
                selected: Some(list.selected),
                widths: vec![
                    Constraint::Length(8),
                    Constraint::Length(13),
                    Constraint::Fill(1),
                    Constraint::Length(9),
                    Constraint::Length(14),
                ],
                page_info: Some(format!("{} features", list.items.len())),
            }
            .render(area, buf, ctx);
        }
        LoadState::Error(e) => message(area, buf, ctx, &format!("Error: {e}")),
        LoadState::NotLoaded | LoadState::Loading => message(area, buf, ctx, "Loading..."),
    }
}

/// A one-line message (loading, error, empty).
pub fn message(area: Rect, buf: &mut Buffer, ctx: &TuiContext, text: &str) {
    use ratatui::style::Style;
    use ratatui::widgets::{Paragraph, Widget};
    let style = Style::default()
        .fg(ctx.theme.base_content)
        .bg(ctx.theme.base_100);
    Paragraph::new(text.to_string())
        .style(style)
        .render(area, buf);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::ActiveOverlay;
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
        let text: String = (0..area.height)
            .flat_map(|y| (0..area.width).map(move |x| (x, y)))
            .map(|p| buf[p].symbol().to_string())
            .collect();
        for needle in ["F-2", "backlog", "R-1", "0/0/4"] {
            assert!(text.contains(needle), "{needle} missing in {text}");
        }
    }
}
