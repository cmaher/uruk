use ratatui::buffer::Buffer;
use ratatui::layout::Rect;
use ratatui::style::Style;
use ratatui::text::{Line, Span};
use ratatui::widgets::Widget;

use crate::context::TuiContext;
use crate::model::LiveStatus;
use crate::navigation::{NavigationModel, TabId};

/// Render a tab bar header into the given area.
///
/// Each tab is displayed as its label text. The active tab uses
/// `primary` bg / `primary_content` fg; inactive tabs use
/// `base_200` bg / `base_content` fg. Reuses v1 theme colors and
/// visual style.
/// Build the display text for a tab label.
///
/// Most tabs use their first letter as the shortcut (e.g. "(t)ickets").
/// The Help tab uses "~" as its shortcut: "(~) help".
fn tab_display_text(tab: TabId) -> String {
    match tab {
        TabId::Help => return " (~) help  ".to_string(),
        // `r` is refresh, so roadmaps switch on `m`.
        TabId::Roadmaps => return " road(m)aps  ".to_string(),
        // `q` is back, so the queue switches on `u`.
        TabId::Queue => return " q(u)eue  ".to_string(),
        _ => {}
    }
    let label = tab.label();
    let shortcut = label
        .chars()
        .next()
        .unwrap_or(' ')
        .to_lowercase()
        .next()
        .unwrap_or(' ');
    let rest = &label[label.chars().next().map(|c| c.len_utf8()).unwrap_or(0)..];
    format!(" ({}){}  ", shortcut, rest.to_lowercase())
}

/// The live-update indicator: its text and colour.
fn live_indicator(ctx: &TuiContext, live: LiveStatus) -> Span<'static> {
    let theme = &ctx.theme;
    let (text, fg) = match live {
        LiveStatus::Connecting => (" ○ connecting ", theme.base_content),
        LiveStatus::Open => (" ● live ", theme.success),
        LiveStatus::Reconnecting => (" ○ reconnecting ", theme.warning),
    };
    Span::styled(text, Style::default().bg(theme.base_200).fg(fg))
}

pub fn render_header(
    area: Rect,
    buf: &mut Buffer,
    ctx: &TuiContext,
    nav: &NavigationModel,
    live: LiveStatus,
) {
    let theme = &ctx.theme;

    // Fill the entire header row with base_200 background first.
    let bg_style = Style::default().bg(theme.base_200).fg(theme.base_content);
    buf.set_style(area, bg_style);

    let spans: Vec<Span> = TabId::all()
        .iter()
        .map(|&tab| {
            let text = tab_display_text(tab);
            let style = if tab == nav.active_tab {
                Style::default().bg(theme.primary).fg(theme.primary_content)
            } else {
                Style::default().bg(theme.base_200).fg(theme.base_content)
            };
            Span::styled(text, style)
        })
        .collect();

    let line = Line::from(spans);
    line.render(area, buf);

    let indicator = live_indicator(ctx, live);
    let width = (indicator.width() as u16).min(area.width);
    let right = Rect::new(area.x + area.width - width, area.y, width, 1);
    Line::from(indicator).render(right, buf);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn render_header_does_not_panic() {
        let ctx = TuiContext::default();
        let nav = NavigationModel::initial();
        let area = Rect::new(0, 0, 80, 1);
        let mut buf = Buffer::empty(area);
        render_header(area, &mut buf, &ctx, &nav, LiveStatus::Open);
    }

    #[test]
    fn render_header_shows_tab_labels() {
        let ctx = TuiContext::default();
        let nav = NavigationModel::initial();
        let area = Rect::new(0, 0, 80, 1);
        let mut buf = Buffer::empty(area);
        render_header(area, &mut buf, &ctx, &nav, LiveStatus::Open);

        let rendered: String = (0..area.width)
            .map(|x| {
                buf.cell((x, 0))
                    .unwrap()
                    .symbol()
                    .chars()
                    .next()
                    .unwrap_or(' ')
            })
            .collect();
        let at = |label: &str| rendered.find(label).expect(label);
        assert!(at("road(m)aps") < at("(f)eatures"), "{rendered}");
        assert!(at("(f)eatures") < at("(t)ickets"), "{rendered}");
        assert!(at("(t)ickets") < at("(~) help"), "{rendered}");
    }

    #[test]
    fn live_indicator_shows_at_the_right_edge() {
        let ctx = TuiContext::default();
        let nav = NavigationModel::initial();
        let area = Rect::new(0, 0, 100, 1);
        for (live, text) in [
            (LiveStatus::Connecting, "connecting"),
            (LiveStatus::Open, "live"),
            (LiveStatus::Reconnecting, "reconnecting"),
        ] {
            let mut buf = Buffer::empty(area);
            render_header(area, &mut buf, &ctx, &nav, live);
            let row: String = (0..area.width)
                .map(|x| buf.cell((x, 0)).unwrap().symbol().to_string())
                .collect();
            assert!(row.trim_end().ends_with(text), "{row}");
        }
    }

    #[test]
    fn active_tab_uses_primary_colors() {
        let ctx = TuiContext::default();
        let nav = NavigationModel::initial(); // active_tab = Tickets
        let area = Rect::new(0, 0, 80, 1);
        let mut buf = Buffer::empty(area);
        render_header(area, &mut buf, &ctx, &nav, LiveStatus::Open);

        // The third tab, " (t)ickets  ", spans x=26..38.
        let cell = buf.cell((30, 0)).unwrap();
        assert_eq!(
            cell.bg, ctx.theme.primary,
            "active tab should use primary bg"
        );
    }

    #[test]
    fn inactive_tab_uses_base_colors() {
        let ctx = TuiContext::default();
        let nav = NavigationModel::initial(); // active_tab = Tickets
        let area = Rect::new(0, 0, 80, 1);
        let mut buf = Buffer::empty(area);
        render_header(area, &mut buf, &ctx, &nav, LiveStatus::Open);

        // The first tab, " road(m)aps  ", is inactive.
        let cell = buf.cell((0, 0)).unwrap();
        assert_eq!(
            cell.bg, ctx.theme.base_200,
            "inactive tab should use base_200 bg"
        );
    }

    #[test]
    fn switching_active_tab_changes_highlight() {
        let ctx = TuiContext::default();
        let mut nav = NavigationModel::initial();
        nav.active_tab = TabId::Help;
        let area = Rect::new(0, 0, 80, 1);
        let mut buf = Buffer::empty(area);
        render_header(area, &mut buf, &ctx, &nav, LiveStatus::Open);

        // The tickets tab should now be inactive (base_200)
        let cell = buf.cell((30, 0)).unwrap();
        assert_eq!(
            cell.bg, ctx.theme.base_200,
            "tickets tab should be inactive"
        );
    }
}
