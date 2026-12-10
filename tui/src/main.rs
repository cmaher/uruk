mod cmd;
mod cmd_runner;
pub mod components;
mod context;
mod create_ticket;
mod draft;
mod editor;
pub mod input;
mod live;
mod markdown;
mod model;
mod msg;
pub(crate) mod navigation;
mod overlay_update;
pub mod pages;
mod plan;
mod plan_ops;
mod terminal;
#[cfg(test)]
mod test_support;
mod theme;
mod ticket_ops;
mod update;
mod view;

use std::io;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use clap::Parser;
use crossterm::event::{self, Event};
use ratatui::Terminal;
use ratatui::backend::CrosstermBackend;
use tokio::sync::mpsc;
use urukui::api::{UiSettings, View};
use urukui::client::UrukClient;

use context::TuiContext;
use terminal::{restore_terminal, setup_terminal};

use cmd_runner::CmdRunner;
use model::Model;
use msg::Msg;
use update::update;
use view::view;

/// Polling interval for crossterm events.
const CROSSTERM_POLL_TIMEOUT: Duration = Duration::from_millis(50);
/// Tick interval for periodic UI housekeeping.
const TICK_INTERVAL: Duration = Duration::from_secs(5);

/// Terminal UI for uruk tickets.
#[derive(Parser)]
#[command(
    name = "urukui",
    after_help = "Finds the server as the uruk CLI does: URUK_URL if set; else `[remote] url` \
in $URUK_HOME/config.toml; else the Unix socket `socket_path` from that file, \
default $URUK_HOME/server.sock. URUK_HOME defaults to ~/.uruk."
)]
struct Cli {}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    Cli::parse();

    // Reach the server before taking over the terminal, so an unreachable
    // server is a plain error message and exit status 1.
    let (client, views, settings, cwd_project) = match connect().await {
        Ok(connected) => connected,
        Err(message) => {
            eprintln!("{message}");
            std::process::exit(1);
        }
    };

    theme::check_truecolor_support(theme::setting_name(settings.theme.as_deref()));

    let mut terminal = setup_terminal()?;

    // Ensure terminal is restored even if the app panics.
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        restore_terminal();
        default_hook(info);
    }));

    let result = tea_loop(&mut terminal, client, views, settings, cwd_project).await;

    restore_terminal();

    result
}

/// What the startup check loads: the client, the saved views, the settings
/// shared with the web UI, and the working directory's project.
type Connected = (UrukClient, Vec<View>, UiSettings, CwdProject);

/// The project containing the working directory (`None`: no project), or why
/// it could not be resolved.
type CwdProject = Result<Option<String>, String>;

/// Resolve the server (as the CLI does), build the client, and load the
/// saved views, the settings and the cwd's project, so the first ticket
/// query is already scoped; any failure but the cwd's is the message to print.
async fn connect() -> Result<Connected, String> {
    let target = urukui::remote::resolve_from_env().map_err(|e| e.to_string())?;
    let client = UrukClient::new(&target).map_err(|e| e.to_string())?;
    let (views, settings, cwd_project) = tokio::join!(
        client.list_views(),
        client.get_settings(),
        resolve_cwd(&client)
    );
    let views = views.map_err(|e| e.to_string())?;
    let settings = settings.map_err(|e| e.to_string())?;
    Ok((client, views, settings, cwd_project))
}

async fn resolve_cwd(client: &UrukClient) -> CwdProject {
    let cwd = std::env::current_dir().map_err(|e| format!("working directory: {e}"))?;
    let resolved = client.resolve_cwd(&cwd.to_string_lossy()).await;
    resolved
        .map(|r| r.map(|r| r.project.key))
        .map_err(|e| e.to_string())
}

/// Poll for one crossterm event and send it through the channel.
/// Returns `true` if the loop should break (error or channel closed).
///
/// When `paused` is true, yields stdin to an external process (e.g. $EDITOR)
/// by sleeping instead of polling for events.
fn read_and_send_event(tx: &mpsc::UnboundedSender<Msg>, paused: &AtomicBool) -> bool {
    if paused.load(Ordering::Acquire) {
        std::thread::sleep(CROSSTERM_POLL_TIMEOUT);
        return false;
    }
    match event::poll(CROSSTERM_POLL_TIMEOUT) {
        Ok(true) => match event::read() {
            Ok(Event::Key(key)) => tx.send(Msg::KeyPressed(key)).is_err(),
            Ok(Event::Resize(..)) => tx.send(Msg::Resized).is_err(),
            Ok(_) => false,
            Err(_) => true,
        },
        Ok(false) => false,
        Err(_) => true,
    }
}

/// The core TEA loop: read events, update model, execute commands, render view.
async fn tea_loop(
    terminal: &mut Terminal<CrosstermBackend<io::Stdout>>,
    client: UrukClient,
    views: Vec<View>,
    settings: UiSettings,
    cwd_project: CwdProject,
) -> anyhow::Result<()> {
    let mut ctx = TuiContext::new(theme::setting_name(settings.theme.as_deref()));

    let (msg_tx, mut msg_rx) = mpsc::unbounded_channel::<Msg>();
    let cmd_runner = CmdRunner::new(msg_tx.clone(), client);

    // Pause flag: when true, the crossterm reader yields stdin to $EDITOR.
    let reader_paused = Arc::new(AtomicBool::new(false));

    // Spawn crossterm reader task
    let crossterm_tx = msg_tx.clone();
    let crossterm_paused = Arc::clone(&reader_paused);
    let _crossterm_handle = tokio::task::spawn_blocking(move || {
        while !crossterm_tx.is_closed() {
            if read_and_send_event(&crossterm_tx, &crossterm_paused) {
                break;
            }
        }
    });

    // Table resizes measured by the view come back through the channel.
    let resize_tx = msg_tx.clone();

    // Spawn tick timer task
    let tick_tx = msg_tx;
    let _tick_handle = tokio::spawn(async move {
        let mut interval = tokio::time::interval(TICK_INTERVAL);
        interval.tick().await; // skip first immediate tick
        loop {
            interval.tick().await;
            if tick_tx.send(Msg::Tick).is_err() {
                break;
            }
        }
    });

    let mut model = Model::initial();
    // The startup check already loaded the views; the list starts on the first.
    pages::tickets_list::set_views(&mut model, views);
    model.theme = settings.theme;
    cmd_runner.execute(cmd::Cmd::SubscribeEvents);

    // The working directory's project is the default for new tickets and
    // the list's scope; it is set before the first ticket query.
    let resolved = msg::DataMsg::CwdResolved(cwd_project);
    let (resolved_model, cmds) = update(model, Msg::Data(Box::new(resolved)));
    model = resolved_model;
    cmd_runner.execute_all(cmds);

    // Trigger the initial data fetch for the starting tab so it doesn't
    // stay stuck on "Loading..." until the user manually refreshes.
    {
        let nav = std::mem::replace(
            &mut model.navigation_model,
            navigation::NavigationModel::initial(),
        );
        let init_cmds = nav.init_current_page(&mut model);
        model.navigation_model = nav;
        cmd_runner.execute_all(init_cmds);
    }

    // Initial render
    draw(terminal, &model, &ctx, &resize_tx)?;

    // Event loop
    while let Some(msg) = msg_rx.recv().await {
        let (new_model, cmds) = update(model, msg);
        model = new_model;

        if model.should_quit {
            break;
        }

        // Apply pending theme swap before rendering.
        if let Some(ref name) = model.pending_theme_swap {
            ctx.swap_theme(name);
            model.pending_theme_swap = None;
        }

        // Editor commands suspend the loop; everything else runs async.
        let (editor_request, remaining) = editor::split_editor_cmd(cmds);
        cmd_runner.execute_all(remaining);

        if let Some(request) = editor_request {
            model = editor::handle_editor_request(
                terminal,
                model,
                request,
                &reader_paused,
                &cmd_runner,
                &ctx,
            )
            .await?;
        }

        // Re-render after each update
        draw(terminal, &model, &ctx, &resize_tx)?;
    }

    Ok(())
}

/// Render the model; when a ticket table does not fit its page size, send
/// the view's resize so the next update corrects it.
fn draw(
    terminal: &mut Terminal<CrosstermBackend<io::Stdout>>,
    model: &model::Model,
    ctx: &TuiContext,
    tx: &mpsc::UnboundedSender<Msg>,
) -> anyhow::Result<()> {
    let mut resize = None;
    terminal.draw(|frame| resize = view(model, frame, ctx))?;
    if let Some(msg) = resize {
        tx.send(msg)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use clap::CommandFactory;

    #[test]
    fn help_names_only_the_real_server_inputs() {
        let help = super::Cli::command().render_help().to_string();
        for input in [
            "URUK_URL",
            "URUK_HOME",
            "[remote] url",
            "socket_path",
            "server.sock",
        ] {
            assert!(help.contains(input), "{input} missing from help");
        }
        for gone in ["URUK_SOCKET", "URUK_REMOTE"] {
            assert!(!help.contains(gone), "{gone} is not a real input");
        }
    }
}
