//! Feature and roadmap operations: optimistic model changes, the rollback
//! that undoes them, and refetching the page once the server answers.

use urukui::api::{Feature, PlanStatus, Rank, Roadmap};

use crate::cmd::Cmd;
use crate::components::banner::BannerVariant;
use crate::model::{LoadState, Model};
use crate::msg::{Msg, PlanOpMsg, PlanOpResult, PlanRollback};
use crate::navigation::PageId;
use crate::plan::{
    PlanItem, PlanKind, ids, move_item, move_roadmap, position, restore_order, status_name,
};
use crate::update::update;

/// Apply the operation to the model, show a status message, and return the
/// call carrying how to undo it.
pub fn request(model: Model, op: PlanOpMsg) -> (Model, Vec<Cmd>) {
    let text = match &op {
        PlanOpMsg::SetStatus { id, status, .. } => {
            format!("Setting {id} to {}...", status_name(*status))
        }
        PlanOpMsg::Rank { id, .. } => format!("Moving {id}..."),
    };
    let (mut model, mut cmds) = update(model, Msg::StatusShow(text));
    let rollback = apply_optimistic(&mut model, &op);
    cmds.push(Cmd::PlanOp { op, rollback });
    (model, cmds)
}

/// Handle a finished operation: refetch the page either way; on error roll
/// back first and show the error.
pub fn result(model: Model, r: PlanOpResult) -> (Model, Vec<Cmd>) {
    let (mut model, _) = update(model, Msg::StatusClear);
    let refresh = page_refresh(&model);
    match r.result {
        Ok(_) => (model, vec![refresh]),
        Err(err) => {
            if let Some(rollback) = r.rollback {
                undo(&mut model, rollback);
            }
            let message = err.to_string();
            let variant = BannerVariant::Error;
            let (model, mut cmds) = update(model, Msg::BannerShow { message, variant });
            cmds.push(refresh);
            (model, cmds)
        }
    }
}

/// Refetch whichever feature or roadmap page is showing.
pub fn page_refresh(model: &Model) -> Cmd {
    match model.navigation_model.current_page() {
        PageId::FeatureList => crate::pages::features_list::fetch_cmd(),
        PageId::FeatureDetail { .. } => crate::pages::feature_detail::fetch_cmd(model),
        PageId::RoadmapList => crate::pages::roadmaps_list::fetch_cmd(),
        PageId::RoadmapDetail { .. } => crate::pages::roadmap_detail::fetch_cmd(model),
        _ => Cmd::None,
    }
}

fn apply_optimistic(model: &mut Model, op: &PlanOpMsg) -> Option<PlanRollback> {
    match op {
        PlanOpMsg::SetStatus { kind, id, status } => {
            let previous = match kind {
                PlanKind::Feature => set_status(feature_copies(model), id, *status),
                PlanKind::Roadmap => set_status(roadmap_copies(model), id, *status),
            }?;
            Some(PlanRollback::Status {
                kind: *kind,
                id: id.clone(),
                status: previous,
            })
        }
        PlanOpMsg::Rank { kind, id, rank } => {
            let order = match kind {
                PlanKind::Feature => reorder(feature_order(model)?, id, rank, move_item),
                PlanKind::Roadmap => reorder(roadmap_order(model)?, id, rank, move_roadmap),
            }?;
            Some(PlanRollback::Order {
                kind: *kind,
                id: id.clone(),
                order,
            })
        }
    }
}

fn undo(model: &mut Model, rollback: PlanRollback) {
    match rollback {
        PlanRollback::Status { kind, id, status } => {
            match kind {
                PlanKind::Feature => set_status(feature_copies(model), &id, status),
                PlanKind::Roadmap => set_status(roadmap_copies(model), &id, status),
            };
        }
        PlanRollback::Order { kind, id, order } => match kind {
            PlanKind::Feature => restore(feature_order(model), &id, &order),
            PlanKind::Roadmap => restore(roadmap_order(model), &id, &order),
        },
    }
}

/// Set `status` on every copy of `id`; returns the status it had.
fn set_status<T: PlanItem>(
    copies: Vec<&mut T>,
    id: &str,
    status: PlanStatus,
) -> Option<PlanStatus> {
    let mut previous = None;
    for item in copies.into_iter().filter(|i| i.id() == id) {
        previous.get_or_insert(item.status());
        item.set_status(status);
    }
    previous
}

/// A reorderable list on the current page: its rows, the page's selection,
/// and the offset of the rows within the selection.
type Ordered<'a, T> = (&'a mut Vec<T>, &'a mut usize, usize);

/// A list's move: places the item next to its anchor, returns its new index.
type Mover<T> = fn(&mut Vec<T>, &str, &Rank) -> Option<usize>;

/// Move `id` next to its anchor, the selection following; returns the old order.
fn reorder<T: PlanItem>(
    (items, selected, offset): Ordered<'_, T>,
    id: &str,
    rank: &Rank,
    mover: Mover<T>,
) -> Option<Vec<String>> {
    let order = ids(items);
    *selected = offset + mover(items, id, rank)?;
    Some(order)
}

fn restore<T: PlanItem>(list: Option<Ordered<'_, T>>, id: &str, order: &[String]) {
    if let Some((items, selected, offset)) = list
        && restore_order(items, order)
        && let Some(i) = position(items, id)
    {
        *selected = offset + i;
    }
}

/// Every feature shown anywhere.
fn feature_copies(model: &mut Model) -> Vec<&mut Feature> {
    let mut copies: Vec<&mut Feature> = model.feature_list.items.iter_mut().collect();
    if let Some(detail) = model.feature_detail.as_mut()
        && let LoadState::Loaded(f) = &mut detail.data
    {
        copies.push(f);
    }
    if let Some(detail) = model.roadmap_detail.as_mut() {
        copies.extend(detail.features.iter_mut());
    }
    copies
}

/// Every roadmap shown anywhere.
fn roadmap_copies(model: &mut Model) -> Vec<&mut Roadmap> {
    let mut copies: Vec<&mut Roadmap> = model.roadmap_list.items.iter_mut().collect();
    if let Some(detail) = model.roadmap_detail.as_mut() {
        if let LoadState::Loaded(r) = &mut detail.data {
            copies.push(r);
        }
        copies.extend(detail.children.iter_mut());
    }
    copies
}

/// The rank-ordered feature list on the current page.
fn feature_order(model: &mut Model) -> Option<Ordered<'_, Feature>> {
    match model.navigation_model.current_page() {
        PageId::FeatureList => {
            let list = &mut model.feature_list;
            Some((&mut list.items, &mut list.selected, 0))
        }
        PageId::RoadmapDetail { .. } => model.roadmap_detail.as_mut().map(|d| {
            let offset = d.children.len();
            (&mut d.features, &mut d.selected, offset)
        }),
        _ => None,
    }
}

/// The rank-ordered roadmap list on the current page.
fn roadmap_order(model: &mut Model) -> Option<Ordered<'_, Roadmap>> {
    match model.navigation_model.current_page() {
        PageId::RoadmapList => {
            let list = &mut model.roadmap_list;
            Some((&mut list.items, &mut list.selected, 0))
        }
        PageId::RoadmapDetail { .. } => model
            .roadmap_detail
            .as_mut()
            .map(|d| (&mut d.children, &mut d.selected, 0)),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cmd::FetchCmd;
    use crate::navigation::TabId;
    use crate::test_support::feature;
    use urukui::client::{ApiError, ClientError};

    fn on_features() -> Model {
        let mut model = Model::initial();
        model.navigation_model.active_tab = TabId::Features;
        model.feature_list.apply(vec![
            feature("F-1", None),
            feature("F-2", None),
            feature("F-3", None),
        ]);
        model
    }

    fn finish(model: Model, cmds: Vec<Cmd>, ok: bool) -> (Model, Vec<Cmd>) {
        let (op, rollback) = cmds
            .into_iter()
            .find_map(|c| match c {
                Cmd::PlanOp { op, rollback } => Some((op, rollback)),
                _ => None,
            })
            .expect("a PlanOp command");
        let result = if ok {
            Ok("done".into())
        } else {
            Err(ClientError::Api(ApiError {
                code: "invalid_argument".into(),
                message: "nope".into(),
                status: 400,
            }))
        };
        update(
            model,
            Msg::PlanOpResult(Box::new(PlanOpResult {
                op,
                result,
                rollback,
            })),
        )
    }

    fn order(model: &Model) -> Vec<String> {
        ids(&model.feature_list.items)
    }

    fn refetches(cmds: &[Cmd]) -> bool {
        cmds.iter().any(|c| match c {
            Cmd::Batch(cmds) => refetches(cmds),
            c => matches!(c, Cmd::Fetch(FetchCmd::Features { roadmap: None })),
        })
    }

    #[test]
    fn status_applies_at_once_and_rolls_back_on_error() {
        let op = PlanOpMsg::SetStatus {
            kind: PlanKind::Feature,
            id: "F-2".into(),
            status: PlanStatus::Completed,
        };
        let (model, cmds) = update(on_features(), Msg::PlanOp(op));
        assert_eq!(model.feature_list.items[1].status, PlanStatus::Completed);
        assert!(model.status.is_some());
        let (model, cmds) = finish(model, cmds, false);
        assert_eq!(model.feature_list.items[1].status, PlanStatus::Backlog);
        assert_eq!(model.banner.unwrap().message, "invalid_argument: nope");
        assert!(model.status.is_none());
        assert!(refetches(&cmds));
    }

    #[test]
    fn status_success_keeps_the_change_and_refetches() {
        let op = PlanOpMsg::SetStatus {
            kind: PlanKind::Feature,
            id: "F-1".into(),
            status: PlanStatus::Planned,
        };
        let (model, cmds) = update(on_features(), Msg::PlanOp(op));
        let (model, cmds) = finish(model, cmds, true);
        assert_eq!(model.feature_list.items[0].status, PlanStatus::Planned);
        assert!(model.banner.is_none());
        assert!(refetches(&cmds));
    }

    #[test]
    fn rank_moves_at_once_and_moves_back_on_error() {
        let op = PlanOpMsg::Rank {
            kind: PlanKind::Feature,
            id: "F-1".into(),
            rank: Rank::After("F-2".into()),
        };
        let (model, cmds) = update(on_features(), Msg::PlanOp(op));
        assert_eq!(order(&model), ["F-2", "F-1", "F-3"]);
        assert_eq!(model.feature_list.selected, 1, "selection follows");
        let (model, cmds) = finish(model, cmds, false);
        assert_eq!(order(&model), ["F-1", "F-2", "F-3"]);
        assert_eq!(model.feature_list.selected, 0);
        assert!(model.banner.is_some());
        assert!(refetches(&cmds));
    }

    #[test]
    fn roadmap_status_reaches_every_copy_and_rolls_back() {
        use crate::test_support::roadmap;
        let mut model = Model::initial();
        model
            .roadmap_list
            .apply(vec![roadmap("R-1", None), roadmap("R-2", Some("R-1"))]);
        model.roadmap_detail = Some(crate::model::RoadmapDetailModel {
            roadmap_id: "R-1".into(),
            data: LoadState::Loaded(roadmap("R-1", None)),
            children: vec![roadmap("R-2", Some("R-1"))],
            features: vec![],
            selected: 0,
        });
        let op = PlanOpMsg::SetStatus {
            kind: PlanKind::Roadmap,
            id: "R-2".into(),
            status: PlanStatus::Canceled,
        };
        let (model, cmds) = update(model, Msg::PlanOp(op));
        let child = |m: &Model| m.roadmap_detail.as_ref().unwrap().children[0].status;
        assert_eq!(child(&model), PlanStatus::Canceled);
        assert_eq!(model.roadmap_list.items[1].status, PlanStatus::Canceled);
        let (model, _) = finish(model, cmds, false);
        assert_eq!(child(&model), PlanStatus::Backlog);
        assert_eq!(model.roadmap_list.items[1].status, PlanStatus::Backlog);
    }

    fn roadmaps_page() -> Model {
        use crate::test_support::roadmap;
        let mut model = Model::initial();
        model.navigation_model.active_tab = TabId::Roadmaps;
        let server = vec![
            roadmap("R-1", None),
            roadmap("R-2", Some("R-1")),
            roadmap("R-3", None),
        ];
        crate::pages::roadmaps_list::apply(model, Ok(server)).0
    }

    fn roadmap_rank(id: &str, rank: Rank) -> Msg {
        let id = id.into();
        Msg::PlanOp(PlanOpMsg::Rank {
            kind: PlanKind::Roadmap,
            id,
            rank,
        })
    }

    #[test]
    fn failed_roadmap_rank_rolls_back_the_list() {
        let (model, cmds) = update(
            roadmaps_page(),
            roadmap_rank("R-1", Rank::After("R-3".into())),
        );
        assert_eq!(ids(&model.roadmap_list.items), ["R-3", "R-1", "R-2"]);
        assert_eq!(model.roadmap_list.selected, 1);
        let (model, _) = finish(model, cmds, false);
        assert_eq!(ids(&model.roadmap_list.items), ["R-1", "R-2", "R-3"]);
        assert_eq!(model.roadmap_list.selected, 0);
        assert!(model.banner.is_some());
    }

    #[test]
    fn failed_ranks_on_a_roadmap_page_roll_back_with_the_offset() {
        use crate::navigation::PageId;
        use crate::test_support::roadmap;
        let detail_page = || {
            let mut model = Model::initial();
            model.navigation_model.tab_stacks.insert(
                TabId::Tickets,
                vec![
                    PageId::TicketList,
                    PageId::RoadmapDetail {
                        roadmap_id: "R-1".into(),
                    },
                ],
            );
            model.roadmap_detail = Some(crate::model::RoadmapDetailModel {
                roadmap_id: "R-1".into(),
                data: LoadState::Loaded(roadmap("R-1", None)),
                children: vec![roadmap("R-2", Some("R-1")), roadmap("R-3", Some("R-1"))],
                features: vec![feature("F-1", Some("R-1")), feature("F-2", Some("R-1"))],
                selected: 0,
            });
            model
        };
        let detail = |m: &Model| m.roadmap_detail.clone().unwrap();

        let (model, cmds) = update(
            detail_page(),
            roadmap_rank("R-2", Rank::After("R-3".into())),
        );
        assert_eq!(ids(&detail(&model).children), ["R-3", "R-2"]);
        assert_eq!(detail(&model).selected, 1);
        let (model, _) = finish(model, cmds, false);
        assert_eq!(ids(&detail(&model).children), ["R-2", "R-3"]);
        assert_eq!(detail(&model).selected, 0);

        let op = Msg::PlanOp(PlanOpMsg::Rank {
            kind: PlanKind::Feature,
            id: "F-1".into(),
            rank: Rank::After("F-2".into()),
        });
        let (model, cmds) = update(detail_page(), op);
        assert_eq!(ids(&detail(&model).features), ["F-2", "F-1"]);
        assert_eq!(detail(&model).selected, 3, "two child roadmaps first");
        let (model, cmds2) = finish(model, cmds, false);
        assert_eq!(ids(&detail(&model).features), ["F-1", "F-2"]);
        assert_eq!(detail(&model).selected, 2);
        assert!(
            cmds2
                .iter()
                .any(|c| matches!(c, Cmd::Batch(b) if b.len() == 3)),
            "refetch"
        );
    }
}
