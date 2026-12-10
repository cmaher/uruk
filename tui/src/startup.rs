//! Startup: reach the server and load what the first screen needs (views,
//! settings, projects, the cwd's project) before taking over the terminal,
//! then build the initial model so the first ticket query is already scoped.

use urukui::api::{UiSettings, View};
use urukui::client::UrukClient;

use crate::cmd::Cmd;
use crate::model::{Model, ProjectChoice};
use crate::msg::{DataMsg, Msg};
use crate::update::update;

/// What the startup check loads besides the client.
pub struct Startup {
    pub views: Vec<View>,
    pub settings: UiSettings,
    /// Non-archived projects, or why they could not be listed.
    pub projects: Result<Vec<ProjectChoice>, String>,
    /// The project containing the working directory (`None`: no project), or
    /// why it could not be resolved.
    pub cwd_project: Result<Option<String>, String>,
}

/// Resolve the server (as the CLI does), build the client and load the
/// startup data; a failure to reach the server, or to load the views or
/// settings, is the message to print.
pub async fn connect() -> Result<(UrukClient, Startup), String> {
    let target = urukui::remote::resolve_from_env().map_err(|e| e.to_string())?;
    let client = UrukClient::new(&target).map_err(|e| e.to_string())?;
    let (views, settings, projects, cwd_project) = tokio::join!(
        client.list_views(),
        client.get_settings(),
        client.list_projects(),
        resolve_cwd(&client)
    );
    let projects = projects
        .map(|all| {
            all.into_iter()
                .filter(|p| p.archived_at.is_none())
                .map(|p| ProjectChoice {
                    key: p.key,
                    name: p.name,
                })
                .collect()
        })
        .map_err(|e| e.to_string());
    let startup = Startup {
        views: views.map_err(|e| e.to_string())?,
        settings: settings.map_err(|e| e.to_string())?,
        projects,
        cwd_project,
    };
    Ok((client, startup))
}

async fn resolve_cwd(client: &UrukClient) -> Result<Option<String>, String> {
    let cwd = std::env::current_dir().map_err(|e| format!("working directory: {e}"))?;
    let resolved = client.resolve_cwd(&cwd.to_string_lossy()).await;
    resolved
        .map(|r| r.map(|r| r.project.key))
        .map_err(|e| e.to_string())
}

/// The model the TEA loop starts from, and the commands that start it:
/// errors go to the banner, then the starting tab loads.
pub fn initial_model(startup: Startup) -> (Model, Vec<Cmd>) {
    let mut model = Model::initial();
    crate::pages::tickets_list::set_views(&mut model, startup.views);
    model.theme = startup.settings.theme;
    let mut cmds = vec![];
    for data in [
        DataMsg::ProjectsLoaded(startup.projects),
        DataMsg::CwdResolved(startup.cwd_project),
    ] {
        let (next, more) = update(model, Msg::Data(Box::new(data)));
        model = next;
        cmds.extend(more);
    }
    let nav = std::mem::replace(
        &mut model.navigation_model,
        crate::navigation::NavigationModel::initial(),
    );
    cmds.extend(nav.init_current_page(&mut model));
    model.navigation_model = nav;
    (model, cmds)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cmd::FetchCmd;
    use crate::model::LoadState;
    use crate::test_support::view;

    fn startup(cwd_project: Result<Option<String>, String>) -> Startup {
        Startup {
            views: vec![view("v1", "Open", "is:open", "a")],
            settings: UiSettings { theme: None },
            projects: Ok(vec![ProjectChoice {
                key: "uruk".into(),
                name: "uruk".into(),
            }]),
            cwd_project,
        }
    }

    fn list_queries(cmds: &[Cmd]) -> Vec<&str> {
        cmds.iter()
            .filter_map(|c| match c {
                Cmd::Fetch(FetchCmd::QueryTickets { q, .. }) => Some(q.as_str()),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn the_first_query_is_scoped_and_projects_are_ready() {
        let (model, cmds) = initial_model(startup(Ok(Some("uruk".into()))));
        assert_eq!(list_queries(&cmds), ["is:open project:uruk"]);
        assert!(matches!(model.projects, LoadState::Loaded(ref p) if p.len() == 1));
    }

    #[test]
    fn a_failed_resolve_starts_unscoped_with_the_error_shown() {
        let (model, cmds) = initial_model(startup(Err("unreachable".into())));
        assert_eq!(list_queries(&cmds), ["is:open"]);
        assert_eq!(model.banner.unwrap().message, "unreachable");
    }
}
