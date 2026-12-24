use ratatui::Frame;
use ratatui::buffer::Buffer;
use ratatui::layout::{Constraint, Layout, Rect};
use ratatui::style::Style;

use crate::context::TuiContext;

use super::components::banner::render_banner;
use super::components::create_action_menu::render_create_action_menu;
use super::components::footer::render_footer;
use super::components::force_close_confirm::render_force_close_confirm;
use super::components::goto_menu::render_goto_menu;
use super::components::header::render_header;
use super::components::help_overlay::render_help_overlay;
use super::components::priority_picker::render_priority_picker;
use super::components::settings_overlay::render_settings_overlay;
use super::components::status::render_status;
use super::components::text_input::render_text_input;
use super::components::type_menu::render_type_menu;
use super::input::FooterCommand;
use super::model::{ActiveOverlay, Model};
use super::msg::Msg;
use super::navigation::PageId;
use super::pages::help_page::render_help_page;
use super::pages::ticket_activities::render_ticket_activities;
use super::pages::ticket_body::render_ticket_body;
use super::pages::ticket_detail::render_ticket_detail;
use super::pages::tickets_list::render_tickets_list;

/// Root view function: renders the current model to the terminal frame.
///
/// In the TEA architecture, the view is a pure function from Model to UI.
/// It reads the model and draws widgets — no mutation, no side effects.
///
/// Layout:
/// - Row 0: Header (tab bar)
/// - Row 1: Sub-header (banner or status message, always reserved)
/// - Row 2..n-1: Content area (page-specific, future)
/// - Row n: Footer (commands from input stack)
///
/// Returns a [`Msg::TableRows`] when the page's ticket table holds a
/// different number of rows than its page size, for the loop to send.
pub fn view(model: &Model, frame: &mut Frame, ctx: &TuiContext) -> Option<Msg> {
    let area = frame.area();

    // Fill the entire frame with the base background so no terminal
    // theme bleeds through in margins or empty regions.
    let base_style = Style::default()
        .bg(ctx.theme.base_100)
        .fg(ctx.theme.base_content);
    frame.buffer_mut().set_style(area, base_style);

    let chunks = Layout::vertical([
        Constraint::Length(1), // header
        Constraint::Length(1), // sub-header (banner or status, always reserved)
        Constraint::Fill(1),   // content
        Constraint::Length(1), // footer
    ])
    .split(area);

    // Header: tab bar
    render_header(
        chunks[0],
        frame.buffer_mut(),
        ctx,
        &model.navigation_model,
        model.live,
    );

    // Sub-header: banner takes priority over status
    if let Some(ref banner) = model.banner {
        render_banner(chunks[1], frame.buffer_mut(), ctx, banner);
    } else if let Some(ref status) = model.status {
        render_status(chunks[1], frame.buffer_mut(), ctx, status);
    }

    // Content area: render the active page.
    let resize = render_page_content(chunks[2], frame.buffer_mut(), ctx, model);

    // Active overlay (rendered on top of content area)
    render_active_overlay(area, frame.buffer_mut(), ctx, model);

    // Footer: commands follow the dispatch priority chain
    let commands = collect_footer_commands(model);
    render_footer(chunks[3], frame.buffer_mut(), ctx, &commands);
    resize
}

/// Collect footer commands following the dispatch priority chain.
///
/// - If an overlay is active: overlay-specific commands + common commands from
///   the input stack (GlobalHandler's `?` etc.)
/// - If a banner is active: banner dismiss hint + input stack + root page commands
/// - Otherwise: input stack + root page commands
fn collect_footer_commands(model: &Model) -> Vec<FooterCommand> {
    if let Some(ref overlay) = model.active_overlay {
        let mut commands = overlay_footer_commands(overlay);
        // Include common (right-side) commands from the input stack so global
        // shortcuts like "? Commands" still appear alongside overlay commands.
        commands.extend(
            model
                .input_stack
                .footer_commands()
                .into_iter()
                .filter(|c| c.common),
        );
        return commands;
    }

    let mut commands = Vec::new();

    if model.banner.is_some() {
        commands.push(FooterCommand {
            key_label: "Esc".to_string(),
            description: "Dismiss".to_string(),
            common: false,
        });
    }

    commands.extend(model.input_stack.footer_commands());
    commands.extend(root_page_footer_commands(model));
    commands
}

/// Collect footer commands for the currently active overlay.
fn overlay_footer_commands(overlay: &ActiveOverlay) -> Vec<FooterCommand> {
    use super::components::create_action_menu;
    use super::components::force_close_confirm;
    use super::components::goto_menu;
    use super::components::help_overlay;
    use super::components::priority_picker;
    use super::components::settings_overlay;
    use super::components::text_input;
    use super::components::type_menu;

    match overlay {
        ActiveOverlay::PriorityPicker { .. } => priority_picker::footer_commands(),
        ActiveOverlay::TypeMenu { .. } => type_menu::footer_commands(),
        ActiveOverlay::GotoMenu { .. } => goto_menu::footer_commands(),
        ActiveOverlay::ViewPicker { .. } => super::components::view_picker::footer_commands(),
        ActiveOverlay::TextInput { .. } => text_input::footer_commands(),
        ActiveOverlay::ForceCloseConfirm { .. } => force_close_confirm::footer_commands(),
        ActiveOverlay::CreateActionMenu { .. } => create_action_menu::footer_commands(),
        ActiveOverlay::ProjectPicker { .. } => super::components::project_picker::footer_commands(),
        ActiveOverlay::Settings { .. } => settings_overlay::footer_commands(),
        ActiveOverlay::Help => help_overlay::footer_commands(),
        ActiveOverlay::StatusPicker { .. } => super::components::status_picker::footer_commands(),
    }
}

/// Collect footer commands from the current root page handler.
///
/// Root pages don't push handlers onto the input stack (they persist across
/// tab switches), so their footer commands are collected separately.
fn root_page_footer_commands(model: &Model) -> Vec<FooterCommand> {
    use super::input::InputHandler;
    use super::pages::ticket_detail::TicketDetailHandler;
    use super::pages::tickets_list::TicketListHandler;

    match model.navigation_model.current_page() {
        PageId::TicketList => TicketListHandler.footer_commands(),
        PageId::TicketDetail { .. } => TicketDetailHandler.footer_commands(),
        PageId::FeatureList => super::pages::features_list::HANDLER.footer_commands(),
        PageId::FeatureDetail { .. } => super::pages::feature_detail::HANDLER.footer_commands(),
        PageId::RoadmapList => super::pages::roadmaps_list::HANDLER.footer_commands(),
        PageId::RoadmapDetail { .. } => super::pages::roadmap_detail::HANDLER.footer_commands(),
        PageId::QueueList => super::pages::queue_list::QueueHandler.footer_commands(),
        PageId::HelpPage => vec![],
        _ => vec![],
    }
}

/// Render the content area based on the current page; returns its ticket
/// table's resize, if any.
fn render_page_content(
    area: Rect,
    buf: &mut Buffer,
    ctx: &TuiContext,
    model: &Model,
) -> Option<Msg> {
    match model.navigation_model.current_page() {
        PageId::TicketList => return render_tickets_list(area, buf, ctx, model),
        PageId::TicketDetail { .. } => return render_ticket_detail(area, buf, ctx, model),
        PageId::FeatureDetail { .. } => {
            return super::pages::feature_detail::render(area, buf, ctx, model);
        }
        PageId::TicketActivities { .. } => render_ticket_activities(area, buf, ctx, model),
        PageId::TicketBody { .. } => render_ticket_body(area, buf, ctx, model),
        PageId::FeatureList => super::pages::features_list::render(area, buf, ctx, model),
        PageId::RoadmapList => super::pages::roadmaps_list::render(area, buf, ctx, model),
        PageId::QueueList => super::pages::queue_list::render(area, buf, ctx, model),
        PageId::RoadmapDetail { .. } => super::pages::roadmap_detail::render(area, buf, ctx, model),
        PageId::HelpPage => render_help_page(area, buf, ctx, model),
    }
    None
}

/// Render the currently active overlay, if any.
fn render_active_overlay(area: Rect, buf: &mut Buffer, ctx: &TuiContext, model: &Model) {
    match &model.active_overlay {
        None => {}
        Some(ActiveOverlay::PriorityPicker { .. }) => {
            render_priority_picker(area, buf, ctx, model);
        }
        Some(ActiveOverlay::TypeMenu { .. }) => {
            render_type_menu(area, buf, ctx, model);
        }
        Some(ActiveOverlay::GotoMenu { .. }) => {
            render_goto_menu(area, buf, ctx, model);
        }
        Some(ActiveOverlay::ViewPicker { .. }) => {
            super::components::view_picker::render_view_picker(area, buf, ctx, model);
        }
        Some(ActiveOverlay::TextInput { purpose, buffer }) => {
            render_text_input(area, buf, ctx, purpose, buffer);
        }
        Some(ActiveOverlay::ForceCloseConfirm { .. }) => {
            render_force_close_confirm(area, buf, ctx, model);
        }
        Some(ActiveOverlay::CreateActionMenu { .. }) => {
            render_create_action_menu(area, buf, ctx, model);
        }
        Some(ActiveOverlay::ProjectPicker { .. }) => {
            super::components::project_picker::render_project_picker(area, buf, ctx, model);
        }
        Some(ActiveOverlay::Settings { .. }) => {
            render_settings_overlay(area, buf, ctx, model);
        }
        Some(ActiveOverlay::Help) => {
            render_help_overlay(area, buf, ctx, model);
        }
        Some(ActiveOverlay::StatusPicker { .. }) => {
            super::components::status_picker::render_status_picker(area, buf, ctx, model);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ratatui::{Terminal, backend::TestBackend};

    #[test]
    fn view_renders_without_panic() {
        let model = Model::initial();
        let ctx = TuiContext::default();
        let backend = TestBackend::new(80, 24);
        let mut terminal = Terminal::new(backend).unwrap();
        terminal
            .draw(|frame| {
                view(&model, frame, &ctx);
            })
            .unwrap();
    }

    #[test]
    fn view_renders_header_with_tab_labels() {
        let model = Model::initial();
        let ctx = TuiContext::default();
        let backend = TestBackend::new(80, 24);
        let mut terminal = Terminal::new(backend).unwrap();
        terminal
            .draw(|frame| {
                view(&model, frame, &ctx);
            })
            .unwrap();

        let buf = terminal.backend().buffer();
        // Header is row 0 - check it contains tab text
        let row0: String = (0..80)
            .map(|x| {
                buf.cell((x, 0))
                    .unwrap()
                    .symbol()
                    .chars()
                    .next()
                    .unwrap_or(' ')
            })
            .collect();
        assert!(row0.contains("ickets"), "header should show Tickets tab");
    }

    #[test]
    fn view_renders_footer_with_global_commands() {
        let model = Model::initial();
        let ctx = TuiContext::default();
        // Use a wide terminal so all footer commands fit (ticket list adds many).
        let backend = TestBackend::new(250, 24);
        let mut terminal = Terminal::new(backend).unwrap();
        terminal
            .draw(|frame| {
                view(&model, frame, &ctx);
            })
            .unwrap();

        let buf = terminal.backend().buffer();
        // Footer is the last row (row 23)
        let last_row: String = (0..250)
            .map(|x| {
                buf.cell((x, 23))
                    .unwrap()
                    .symbol()
                    .chars()
                    .next()
                    .unwrap_or(' ')
            })
            .collect();
        // GlobalHandler provides only "?" Commands as common footer
        assert!(
            last_row.contains("Commands"),
            "footer should show ? Commands hint, got: {last_row}"
        );
    }

    /// The list's table gets the content height less the query line,
    /// borders and header; once it has that size the view asks nothing.
    #[test]
    fn view_measures_the_list_table_from_the_terminal_height() {
        let ctx = TuiContext::default();
        let measure = |model: &Model, height: u16| {
            let mut terminal = Terminal::new(TestBackend::new(80, height)).unwrap();
            let mut resize = None;
            terminal
                .draw(|frame| resize = view(model, frame, &ctx))
                .unwrap();
            resize
        };
        let mut model = Model::initial();
        // 40 rows: header, sub-header, footer, query line, borders, table header.
        match measure(&model, 40) {
            Some(Msg::TableRows {
                target: crate::msg::QueryTarget::List,
                rows,
            }) => assert_eq!(rows, 33),
            other => panic!("expected a list resize, got {other:?}"),
        }
        model.ticket_list.table.page_size = 33;
        assert!(measure(&model, 40).is_none());
        assert!(matches!(
            measure(&model, 5),
            Some(Msg::TableRows { rows: 1, .. })
        ));
    }
}
