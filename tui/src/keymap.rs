use std::collections::HashMap;

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};

/// Tab identifier for tab-switching actions in the keymap.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TabId {
    Tickets,
    Features,
    Roadmaps,
}

/// Semantic actions resolved from raw key events.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Action {
    NavigateUp,
    NavigateDown,
    PageLeft,
    PageRight,
    Select,
    Back,
    Quit,
    SwitchTab(TabId),
    Refresh,
    SetPriority,
    SetBranch,
    CloseTicket,
    OpenTicket,
    OpenSettings,
    CreateTicket,
    OpenActivities,
    OpenDescription,
    Goto,
    PickView,
    EditQuery,
}

/// A resolved key binding: modifier flags + key code.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct KeyBinding {
    pub code: KeyCode,
    pub modifiers: KeyModifiers,
}

/// Maps raw `KeyEvent`s to semantic `Action`s.
///
/// The default keymap provides vim-style and arrow-key bindings.
#[derive(Debug, Clone)]
pub struct Keymap {
    bindings: HashMap<KeyBinding, Action>,
}

impl Default for Keymap {
    fn default() -> Self {
        let mut bindings = HashMap::new();
        insert_navigation_bindings(&mut bindings);
        insert_fixed_action_bindings(&mut bindings);
        Self { bindings }
    }
}

/// Insert vim-style and arrow-key navigation bindings (up/down/left/right).
fn insert_navigation_bindings(bindings: &mut HashMap<KeyBinding, Action>) {
    // navigate_up = [k, Up]
    bindings.insert(
        KeyBinding {
            code: KeyCode::Char('k'),
            modifiers: KeyModifiers::NONE,
        },
        Action::NavigateUp,
    );
    bindings.insert(
        KeyBinding {
            code: KeyCode::Up,
            modifiers: KeyModifiers::NONE,
        },
        Action::NavigateUp,
    );

    // navigate_down = [j, Down]
    bindings.insert(
        KeyBinding {
            code: KeyCode::Char('j'),
            modifiers: KeyModifiers::NONE,
        },
        Action::NavigateDown,
    );
    bindings.insert(
        KeyBinding {
            code: KeyCode::Down,
            modifiers: KeyModifiers::NONE,
        },
        Action::NavigateDown,
    );

    // navigate_left = [h, Left]
    bindings.insert(
        KeyBinding {
            code: KeyCode::Char('h'),
            modifiers: KeyModifiers::NONE,
        },
        Action::PageLeft,
    );
    bindings.insert(
        KeyBinding {
            code: KeyCode::Left,
            modifiers: KeyModifiers::NONE,
        },
        Action::PageLeft,
    );

    // navigate_right = [l, Right]
    bindings.insert(
        KeyBinding {
            code: KeyCode::Char('l'),
            modifiers: KeyModifiers::NONE,
        },
        Action::PageRight,
    );
    bindings.insert(
        KeyBinding {
            code: KeyCode::Right,
            modifiers: KeyModifiers::NONE,
        },
        Action::PageRight,
    );

    insert_ctrl_page_bindings(bindings);
}

/// Insert Ctrl-F (page forward) and Ctrl-B (page backward) bindings.
///
fn insert_ctrl_page_bindings(bindings: &mut HashMap<KeyBinding, Action>) {
    bindings.insert(
        KeyBinding {
            code: KeyCode::Char('f'),
            modifiers: KeyModifiers::CONTROL,
        },
        Action::PageRight,
    );
    bindings.insert(
        KeyBinding {
            code: KeyCode::Char('b'),
            modifiers: KeyModifiers::CONTROL,
        },
        Action::PageLeft,
    );
}

/// Insert fixed action bindings: tabs, refresh, settings.
fn insert_fixed_action_bindings(bindings: &mut HashMap<KeyBinding, Action>) {
    insert_tab_and_ui_bindings(bindings);
    insert_ticket_navigation_bindings(bindings);
    insert_ticket_action_bindings(bindings);
}

/// Insert tab switching, refresh, and settings bindings.
fn insert_tab_and_ui_bindings(bindings: &mut HashMap<KeyBinding, Action>) {
    // tab_tickets = [t]
    bindings.insert(
        KeyBinding {
            code: KeyCode::Char('t'),
            modifiers: KeyModifiers::NONE,
        },
        Action::SwitchTab(TabId::Tickets),
    );

    // tab_features = [f]
    bindings.insert(
        KeyBinding {
            code: KeyCode::Char('f'),
            modifiers: KeyModifiers::NONE,
        },
        Action::SwitchTab(TabId::Features),
    );

    // tab_roadmaps = [m] (`r` is refresh)
    bindings.insert(
        KeyBinding {
            code: KeyCode::Char('m'),
            modifiers: KeyModifiers::NONE,
        },
        Action::SwitchTab(TabId::Roadmaps),
    );

    // refresh = [r]
    bindings.insert(
        KeyBinding {
            code: KeyCode::Char('r'),
            modifiers: KeyModifiers::NONE,
        },
        Action::Refresh,
    );

    // open_settings = [,]
    bindings.insert(
        KeyBinding {
            code: KeyCode::Char(','),
            modifiers: KeyModifiers::NONE,
        },
        Action::OpenSettings,
    );
}

/// Insert ticket navigation bindings: select, back, quit.
fn insert_ticket_navigation_bindings(bindings: &mut HashMap<KeyBinding, Action>) {
    // select = [Enter, Space]
    bindings.insert(
        KeyBinding {
            code: KeyCode::Enter,
            modifiers: KeyModifiers::NONE,
        },
        Action::Select,
    );
    bindings.insert(
        KeyBinding {
            code: KeyCode::Char(' '),
            modifiers: KeyModifiers::NONE,
        },
        Action::Select,
    );

    // back = [Esc]
    bindings.insert(
        KeyBinding {
            code: KeyCode::Esc,
            modifiers: KeyModifiers::NONE,
        },
        Action::Back,
    );

    // back (also) = [q]
    bindings.insert(
        KeyBinding {
            code: KeyCode::Char('q'),
            modifiers: KeyModifiers::NONE,
        },
        Action::Back,
    );

    // quit = [Q]
    bindings.insert(
        KeyBinding {
            code: KeyCode::Char('Q'),
            modifiers: KeyModifiers::SHIFT,
        },
        Action::Quit,
    );
}

/// Insert ticket action bindings: priority, branch, close, open, create,
/// activities, description, goto.
fn insert_ticket_action_bindings(bindings: &mut HashMap<KeyBinding, Action>) {
    // set_priority = [P]
    bindings.insert(
        KeyBinding {
            code: KeyCode::Char('P'),
            modifiers: KeyModifiers::SHIFT,
        },
        Action::SetPriority,
    );

    // set_branch = [B]
    bindings.insert(
        KeyBinding {
            code: KeyCode::Char('B'),
            modifiers: KeyModifiers::SHIFT,
        },
        Action::SetBranch,
    );

    // close_ticket = [X]
    bindings.insert(
        KeyBinding {
            code: KeyCode::Char('X'),
            modifiers: KeyModifiers::SHIFT,
        },
        Action::CloseTicket,
    );

    // open_ticket = [O]
    bindings.insert(
        KeyBinding {
            code: KeyCode::Char('O'),
            modifiers: KeyModifiers::SHIFT,
        },
        Action::OpenTicket,
    );

    // create_ticket = [C]
    bindings.insert(
        KeyBinding {
            code: KeyCode::Char('C'),
            modifiers: KeyModifiers::SHIFT,
        },
        Action::CreateTicket,
    );

    // open_activities = [a]
    bindings.insert(
        KeyBinding {
            code: KeyCode::Char('a'),
            modifiers: KeyModifiers::NONE,
        },
        Action::OpenActivities,
    );

    // open_description = [d]
    bindings.insert(
        KeyBinding {
            code: KeyCode::Char('d'),
            modifiers: KeyModifiers::NONE,
        },
        Action::OpenDescription,
    );

    // goto = [g]
    bindings.insert(
        KeyBinding {
            code: KeyCode::Char('g'),
            modifiers: KeyModifiers::NONE,
        },
        Action::Goto,
    );

    // pick_view = [v]
    bindings.insert(
        KeyBinding {
            code: KeyCode::Char('v'),
            modifiers: KeyModifiers::NONE,
        },
        Action::PickView,
    );

    // edit_query = [/]
    bindings.insert(
        KeyBinding {
            code: KeyCode::Char('/'),
            modifiers: KeyModifiers::NONE,
        },
        Action::EditQuery,
    );
}

impl Keymap {
    /// Returns a display label for the primary key bound to the given action.
    ///
    /// Prefers short character labels over named keys (arrows, etc.).
    pub fn label_for(&self, action: &Action) -> String {
        let mut char_label: Option<String> = None;
        let mut named_label: Option<String> = None;

        let matching = self
            .bindings
            .iter()
            .filter(|(_, a)| *a == action)
            .map(|(kb, _)| kb);

        for kb in matching {
            let label = key_binding_display(kb);
            if label.is_empty() {
                continue;
            }
            let is_char = matches!(kb.code, KeyCode::Char(_));
            if is_char
                && char_label
                    .as_ref()
                    .is_none_or(|cur| label.len() < cur.len())
            {
                char_label = Some(label);
            } else if !is_char && named_label.is_none() {
                named_label = Some(label);
            }
        }

        char_label.or(named_label).unwrap_or_default()
    }

    /// Returns a combined display label for two related actions (e.g. "h/l"
    /// for PageLeft/PageRight).
    pub fn combined_label(&self, a1: &Action, a2: &Action) -> String {
        let l1 = self.label_for(a1);
        let l2 = self.label_for(a2);
        if l1.is_empty() && l2.is_empty() {
            String::new()
        } else if l1.is_empty() {
            l2
        } else if l2.is_empty() {
            l1
        } else {
            format!("{l1}/{l2}")
        }
    }

    /// Resolve a raw `KeyEvent` to a semantic `Action`, if any binding matches.
    pub fn resolve(&self, event: KeyEvent) -> Option<Action> {
        let binding = KeyBinding {
            code: event.code,
            modifiers: normalize_modifiers(event),
        };
        self.bindings.get(&binding).cloned()
    }
}

/// Normalize modifiers for matching purposes.
///
/// Crossterm reports `SHIFT` for uppercase characters on some platforms,
/// but not others. We normalize so that `Char('Q')` always carries `SHIFT`.
fn normalize_modifiers(event: KeyEvent) -> KeyModifiers {
    let mut mods = event.modifiers;
    if let KeyCode::Char(c) = event.code {
        if c.is_ascii_uppercase() {
            mods |= KeyModifiers::SHIFT;
        } else {
            mods -= KeyModifiers::SHIFT;
        }
    }
    mods
}

/// Convert a `KeyBinding` to a human-readable display string.
fn key_binding_display(kb: &KeyBinding) -> String {
    let base = match kb.code {
        KeyCode::Char(' ') => "Space",
        KeyCode::Char(c) => {
            if kb.modifiers.contains(KeyModifiers::CONTROL) {
                return format!("C-{c}");
            }
            return c.to_string();
        }
        KeyCode::Up => "Up",
        KeyCode::Down => "Down",
        KeyCode::Left => "Left",
        KeyCode::Right => "Right",
        KeyCode::Enter => "Enter",
        KeyCode::Esc => "Esc",
        KeyCode::Tab => "Tab",
        KeyCode::Backspace => "Backspace",
        KeyCode::Delete => "Delete",
        KeyCode::Home => "Home",
        KeyCode::End => "End",
        KeyCode::PageUp => "PageUp",
        KeyCode::PageDown => "PageDown",
        KeyCode::F(n) => return format!("F{n}"),
        _ => return String::new(),
    };
    base.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_keymap_navigate_up() {
        let keymap = Keymap::default();
        let event_k = KeyEvent::new(KeyCode::Char('k'), KeyModifiers::NONE);
        let event_up = KeyEvent::new(KeyCode::Up, KeyModifiers::NONE);
        assert_eq!(keymap.resolve(event_k), Some(Action::NavigateUp));
        assert_eq!(keymap.resolve(event_up), Some(Action::NavigateUp));
    }

    #[test]
    fn default_keymap_navigate_down() {
        let keymap = Keymap::default();
        let event_j = KeyEvent::new(KeyCode::Char('j'), KeyModifiers::NONE);
        let event_down = KeyEvent::new(KeyCode::Down, KeyModifiers::NONE);
        assert_eq!(keymap.resolve(event_j), Some(Action::NavigateDown));
        assert_eq!(keymap.resolve(event_down), Some(Action::NavigateDown));
    }

    #[test]
    fn default_keymap_page_left_right() {
        let keymap = Keymap::default();
        assert_eq!(
            keymap.resolve(KeyEvent::new(KeyCode::Char('h'), KeyModifiers::NONE)),
            Some(Action::PageLeft),
        );
        assert_eq!(
            keymap.resolve(KeyEvent::new(KeyCode::Left, KeyModifiers::NONE)),
            Some(Action::PageLeft),
        );
        assert_eq!(
            keymap.resolve(KeyEvent::new(KeyCode::Char('l'), KeyModifiers::NONE)),
            Some(Action::PageRight),
        );
        assert_eq!(
            keymap.resolve(KeyEvent::new(KeyCode::Right, KeyModifiers::NONE)),
            Some(Action::PageRight),
        );
    }

    #[test]
    fn default_keymap_tabs() {
        let keymap = Keymap::default();
        assert_eq!(
            keymap.resolve(KeyEvent::new(KeyCode::Char('t'), KeyModifiers::NONE)),
            Some(Action::SwitchTab(TabId::Tickets)),
        );
        assert_eq!(
            keymap.resolve(KeyEvent::new(KeyCode::Char('f'), KeyModifiers::NONE)),
            Some(Action::SwitchTab(TabId::Features)),
        );
        assert_eq!(
            keymap.resolve(KeyEvent::new(KeyCode::Char('m'), KeyModifiers::NONE)),
            Some(Action::SwitchTab(TabId::Roadmaps)),
        );
    }

    #[test]
    fn default_keymap_select_back_quit() {
        let keymap = Keymap::default();
        assert_eq!(
            keymap.resolve(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE)),
            Some(Action::Select),
        );
        assert_eq!(
            keymap.resolve(KeyEvent::new(KeyCode::Esc, KeyModifiers::NONE)),
            Some(Action::Back),
        );
        assert_eq!(
            keymap.resolve(KeyEvent::new(KeyCode::Char('Q'), KeyModifiers::SHIFT)),
            Some(Action::Quit),
        );
    }

    #[test]
    fn default_keymap_unbound_returns_none() {
        let keymap = Keymap::default();
        assert_eq!(
            keymap.resolve(KeyEvent::new(KeyCode::Char('z'), KeyModifiers::NONE)),
            None,
        );
    }

    #[test]
    fn default_keymap_refresh() {
        let keymap = Keymap::default();
        assert_eq!(
            keymap.resolve(KeyEvent::new(KeyCode::Char('r'), KeyModifiers::NONE)),
            Some(Action::Refresh),
        );
    }

    #[test]
    fn default_keymap_set_priority() {
        let keymap = Keymap::default();
        assert_eq!(
            keymap.resolve(KeyEvent::new(KeyCode::Char('P'), KeyModifiers::SHIFT)),
            Some(Action::SetPriority),
        );
    }

    #[test]
    fn default_keymap_create_ticket() {
        let keymap = Keymap::default();
        assert_eq!(
            keymap.resolve(KeyEvent::new(KeyCode::Char('C'), KeyModifiers::SHIFT)),
            Some(Action::CreateTicket),
        );
    }

    #[test]
    fn default_keymap_view_picker_and_query() {
        let keymap = Keymap::default();
        assert_eq!(
            keymap.resolve(KeyEvent::new(KeyCode::Char('v'), KeyModifiers::NONE)),
            Some(Action::PickView),
        );
        assert_eq!(
            keymap.resolve(KeyEvent::new(KeyCode::Char('/'), KeyModifiers::NONE)),
            Some(Action::EditQuery),
        );
    }
}
