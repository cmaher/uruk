//! What features and roadmaps ("plan items") share: status names, the list
//! model, the page key map, and sibling-aware reordering.

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use urukui::api::{Feature, PlanStatus, Rank, Roadmap};

use crate::input::{FooterCommand, InputHandler, InputResult};
use crate::model::LoadState;
use crate::msg::{Msg, NavMsg};

/// Which kind of plan item an operation or picker is about.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlanKind {
    Feature,
    Roadmap,
}

/// A feature or roadmap, as the shared list and rank code sees it.
pub trait PlanItem {
    fn id(&self) -> &str;
    fn title(&self) -> &str;
    fn status(&self) -> PlanStatus;
    fn set_status(&mut self, status: PlanStatus);
    /// The rank scope: items with equal values here are siblings (a
    /// feature's roadmap, a roadmap's parent).
    fn sibling_of(&self) -> Option<&str>;
}

impl PlanItem for Feature {
    fn id(&self) -> &str {
        &self.id
    }
    fn title(&self) -> &str {
        &self.title
    }
    fn status(&self) -> PlanStatus {
        self.status
    }
    fn set_status(&mut self, status: PlanStatus) {
        self.status = status;
    }
    fn sibling_of(&self) -> Option<&str> {
        self.roadmap.as_deref()
    }
}

impl PlanItem for Roadmap {
    fn id(&self) -> &str {
        &self.id
    }
    fn title(&self) -> &str {
        &self.title
    }
    fn status(&self) -> PlanStatus {
        self.status
    }
    fn set_status(&mut self, status: PlanStatus) {
        self.status = status;
    }
    fn sibling_of(&self) -> Option<&str> {
        self.parent.as_deref()
    }
}

/// Every settable status, in picker order.
pub const STATUSES: [PlanStatus; 5] = [
    PlanStatus::Backlog,
    PlanStatus::Planned,
    PlanStatus::InProgress,
    PlanStatus::Completed,
    PlanStatus::Canceled,
];

pub fn status_name(status: PlanStatus) -> &'static str {
    match status {
        PlanStatus::Backlog => "backlog",
        PlanStatus::Planned => "planned",
        PlanStatus::InProgress => "in progress",
        PlanStatus::Completed => "completed",
        PlanStatus::Canceled => "canceled",
        PlanStatus::Unknown => "unknown",
    }
}

/// A rank-ordered list of plan items with one selected row.
#[derive(Debug, Clone)]
pub struct PlanListModel<T> {
    pub data: LoadState<()>,
    pub items: Vec<T>,
    pub selected: usize,
}

impl<T: PlanItem> PlanListModel<T> {
    pub fn empty() -> Self {
        Self {
            data: LoadState::NotLoaded,
            items: vec![],
            selected: 0,
        }
    }

    pub fn navigate(&mut self, delta: i32) {
        self.selected = step(self.selected, self.items.len(), delta);
    }

    pub fn selected_item(&self) -> Option<&T> {
        self.items.get(self.selected)
    }

    /// Replace the rows, keeping the selected item selected when it is still there.
    pub fn apply(&mut self, items: Vec<T>) {
        let keep = self.selected_item().map(|i| i.id().to_string());
        self.selected = reselect(&items, keep.as_deref(), self.selected);
        self.items = items;
        self.data = LoadState::Loaded(());
    }
}

/// Move a selection by `delta` within `len` rows.
pub fn step(selected: usize, len: usize, delta: i32) -> usize {
    if delta < 0 {
        selected.saturating_sub(1)
    } else if selected + 1 < len {
        selected + 1
    } else {
        selected
    }
}

/// The index of `keep` in `items`, else `fallback` clamped to the rows.
pub fn reselect<T: PlanItem>(items: &[T], keep: Option<&str>, fallback: usize) -> usize {
    keep.and_then(|id| position(items, id))
        .unwrap_or_else(|| fallback.min(items.len().saturating_sub(1)))
}

pub fn position<T: PlanItem>(items: &[T], id: &str) -> Option<usize> {
    items.iter().position(|i| i.id() == id)
}

pub fn ids<T: PlanItem>(items: &[T]) -> Vec<String> {
    items.iter().map(|i| i.id().to_string()).collect()
}

/// The request moving item `i` one place up (`delta < 0`) or down: before
/// or after the nearest sibling in that direction. `None` at either end.
pub fn rank_request<T: PlanItem>(items: &[T], i: usize, delta: i32) -> Option<(String, Rank)> {
    let item = items.get(i)?;
    let sibling = |j: &usize| items[*j].sibling_of() == item.sibling_of();
    let anchor = if delta < 0 {
        (0..i).rev().find(sibling)
    } else {
        (i + 1..items.len()).find(sibling)
    }?;
    let other = items[anchor].id().to_string();
    let rank = if delta < 0 {
        Rank::Before(other)
    } else {
        Rank::After(other)
    };
    Some((item.id().to_string(), rank))
}

/// Move `id` directly before or after its anchor; returns its new index.
pub fn move_item<T: PlanItem>(items: &mut Vec<T>, id: &str, rank: &Rank) -> Option<usize> {
    let (anchor, after) = match rank {
        Rank::Before(a) => (a, false),
        Rank::After(a) => (a, true),
    };
    let from = position(items, id)?;
    position(items, anchor)?;
    let item = items.remove(from);
    let to = position(items, anchor).expect("anchor checked above") + usize::from(after);
    items.insert(to, item);
    Some(to)
}

/// Put the rows back in `order`; does nothing unless they are the same rows.
pub fn restore_order<T: PlanItem>(items: &mut [T], order: &[String]) -> bool {
    let same =
        items.len() == order.len() && items.iter().all(|i| order.iter().any(|o| o == i.id()));
    if same {
        items.sort_by_key(|i| order.iter().position(|o| o == i.id()));
    }
    same
}

/// Keys of the feature and roadmap pages.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PlanNav {
    /// Move the selection by `delta` rows.
    Navigate {
        delta: i32,
    },
    PageLeft,
    PageRight,
    /// Open the selected row.
    Select,
    Refresh,
    /// Open the status picker.
    Status,
    /// Move the selected item up (-1) or down (+1) among its siblings.
    Rank {
        delta: i32,
    },
    /// Open the full description.
    Description,
}

fn plan_key(key: KeyEvent) -> Option<PlanNav> {
    let plain = key.modifiers == KeyModifiers::NONE;
    let nav = match key.code {
        KeyCode::Char('k') | KeyCode::Up if plain => PlanNav::Navigate { delta: -1 },
        KeyCode::Char('j') | KeyCode::Down if plain => PlanNav::Navigate { delta: 1 },
        KeyCode::Char('h') | KeyCode::Left if plain => PlanNav::PageLeft,
        KeyCode::Char('l') | KeyCode::Right if plain => PlanNav::PageRight,
        KeyCode::Char(' ') | KeyCode::Enter if plain => PlanNav::Select,
        KeyCode::Char('r') if plain => PlanNav::Refresh,
        KeyCode::Char('d') if plain => PlanNav::Description,
        // Uppercase without requiring SHIFT: some terminals omit it.
        KeyCode::Char('S') => PlanNav::Status,
        KeyCode::Char('J') => PlanNav::Rank { delta: 1 },
        KeyCode::Char('K') => PlanNav::Rank { delta: -1 },
        _ => return None,
    };
    Some(nav)
}

/// Root-page key handler for a feature or roadmap page; `footer` lists
/// `(key, description, common)`.
pub struct PlanHandler {
    pub name: &'static str,
    pub footer: &'static [(&'static str, &'static str, bool)],
}

impl InputHandler for PlanHandler {
    fn handle_key(&self, key: KeyEvent) -> InputResult {
        match plan_key(key) {
            Some(nav) => InputResult::Capture(Msg::Nav(NavMsg::Plan(nav))),
            None => InputResult::Bubble,
        }
    }

    fn footer_commands(&self) -> Vec<FooterCommand> {
        self.footer
            .iter()
            .map(|(key, description, common)| FooterCommand {
                key_label: key.to_string(),
                description: description.to_string(),
                common: *common,
            })
            .collect()
    }

    fn name(&self) -> &str {
        self.name
    }
}

/// Footer entries every plan page shares (right side).
pub const COMMON_FOOTER: [(&str, &str, bool); 2] =
    [("j/k", "Navigate", true), ("Enter", "Open", true)];

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::feature;

    fn features(spec: &[(&str, Option<&str>)]) -> Vec<Feature> {
        spec.iter().map(|(id, r)| feature(id, *r)).collect()
    }

    #[test]
    fn rank_skips_items_of_other_roadmaps() {
        let items = features(&[("F-1", Some("R-1")), ("F-2", None), ("F-3", Some("R-1"))]);
        assert_eq!(
            rank_request(&items, 0, 1),
            Some(("F-1".into(), Rank::After("F-3".into())))
        );
        assert_eq!(
            rank_request(&items, 2, -1),
            Some(("F-3".into(), Rank::Before("F-1".into())))
        );
        assert_eq!(rank_request(&items, 1, 1), None, "no sibling below");
        assert_eq!(rank_request(&items, 0, -1), None, "top");
    }

    #[test]
    fn move_then_restore() {
        let mut items = features(&[("F-1", None), ("F-2", None), ("F-3", None)]);
        let before = ids(&items);
        assert_eq!(
            move_item(&mut items, "F-1", &Rank::After("F-3".into())),
            Some(2)
        );
        assert_eq!(ids(&items), ["F-2", "F-3", "F-1"]);
        assert_eq!(
            move_item(&mut items, "F-1", &Rank::Before("F-2".into())),
            Some(0)
        );
        assert_eq!(ids(&items), ["F-1", "F-2", "F-3"]);
        move_item(&mut items, "F-3", &Rank::Before("F-1".into()));
        assert!(restore_order(&mut items, &before));
        assert_eq!(ids(&items), before);
        assert!(!restore_order(&mut items[..2], &before), "different rows");
        assert_eq!(
            move_item(&mut items, "F-1", &Rank::After("F-9".into())),
            None
        );
        assert_eq!(ids(&items), before);
    }

    #[test]
    fn apply_keeps_the_selected_item() {
        let mut list = PlanListModel::empty();
        list.apply(features(&[("F-1", None), ("F-2", None)]));
        list.navigate(1);
        list.apply(features(&[("F-2", None), ("F-1", None), ("F-3", None)]));
        assert_eq!(list.selected, 0);
        list.apply(features(&[("F-9", None)]));
        assert_eq!(list.selected, 0);
        assert!(list.data.is_loaded());
    }

    #[test]
    fn keys_map_to_plan_nav() {
        let handler = PlanHandler {
            name: "t",
            footer: &COMMON_FOOTER,
        };
        let press = |c| handler.handle_key(KeyEvent::new(KeyCode::Char(c), KeyModifiers::NONE));
        assert!(matches!(
            press('J'),
            InputResult::Capture(Msg::Nav(NavMsg::Plan(PlanNav::Rank { delta: 1 })))
        ));
        assert!(matches!(
            press('S'),
            InputResult::Capture(Msg::Nav(NavMsg::Plan(PlanNav::Status)))
        ));
        assert!(matches!(press('t'), InputResult::Bubble));
        assert_eq!(handler.footer_commands().len(), 2);
    }
}
