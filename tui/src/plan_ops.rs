//! Feature and roadmap operations: optimistic model changes, the rollback
//! that undoes them, and refetching the page once the server answers.

use urukui::api::{Feature, PlanStatus};

use crate::cmd::Cmd;
use crate::components::banner::BannerVariant;
use crate::model::{LoadState, Model};
use crate::msg::{Msg, PlanOpMsg, PlanOpResult, PlanRollback};
use crate::navigation::PageId;
use crate::plan::{PlanItem, PlanKind, ids, move_item, position, restore_order, status_name};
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
        _ => Cmd::None,
    }
}

fn apply_optimistic(model: &mut Model, op: &PlanOpMsg) -> Option<PlanRollback> {
    match op {
        PlanOpMsg::SetStatus { kind, id, status } => {
            let previous = match kind {
                PlanKind::Feature => set_status(feature_copies(model), id, *status),
            }?;
            Some(PlanRollback::Status {
                kind: *kind,
                id: id.clone(),
                status: previous,
            })
        }
        PlanOpMsg::Rank { kind, id, rank } => {
            let (items, selected, offset) = match kind {
                PlanKind::Feature => feature_order(model)?,
            };
            let order = ids(items);
            *selected = offset + move_item(items, id, rank)?;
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
        PlanRollback::Status { kind, id, status } => match kind {
            PlanKind::Feature => {
                set_status(feature_copies(model), &id, status);
            }
        },
        PlanRollback::Order { kind, id, order } => match kind {
            PlanKind::Feature => {
                if let Some(list) = feature_order(model) {
                    restore(list, &id, &order);
                }
            }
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

fn restore<T: PlanItem>((items, selected, offset): Ordered<'_, T>, id: &str, order: &[String]) {
    if restore_order(items, order)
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
    copies
}

/// The rank-ordered feature list on the current page.
fn feature_order(model: &mut Model) -> Option<Ordered<'_, Feature>> {
    match model.navigation_model.current_page() {
        PageId::FeatureList => {
            let list = &mut model.feature_list;
            Some((&mut list.items, &mut list.selected, 0))
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cmd::FetchCmd;
    use crate::navigation::TabId;
    use crate::test_support::feature;
    use urukui::api::Rank;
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
        cmds.iter()
            .any(|c| matches!(c, Cmd::Fetch(FetchCmd::Features)))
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
}
