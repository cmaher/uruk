//! Startup: reach the server and load what the first screen needs (views,
//! settings, projects, the cwd's project) before taking over the terminal,
//! then build the initial model so the first ticket query is already scoped.

use urukui::api::{UiSettings, View};
use urukui::client::UrukClient;

use crate::cmd::Cmd;
use crate::model::{Model, ProjectChoice};
use crate::msg::{DataMsg, Msg};
use crate::state::{DirState, StateStore, restore};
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
    /// Where the launch directory's state is kept (`None`: it can't be).
    pub store: Option<StateStore>,
    /// The launch directory's saved entry, or why the file can't be read.
    pub saved: Result<Option<DirState>, String>,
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
    let (store, saved) = match StateStore::from_env() {
        Ok(store) => {
            let saved = store.load();
            (Some(store), saved)
        }
        Err(e) => (None, Err(e)),
    };
    let startup = Startup {
        views: views.map_err(|e| e.to_string())?,
        settings: settings.map_err(|e| e.to_string())?,
        projects,
        cwd_project,
        store,
        saved,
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
/// errors go to the banner, the list's first query is the launch directory's
/// restored state (or the cwd project and first view), then the starting
/// tab loads.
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
    let entry = match startup.saved {
        Ok(entry) => entry,
        Err(message) => {
            let variant = crate::components::banner::BannerVariant::Error;
            let (next, more) = update(model, Msg::BannerShow { message, variant });
            model = next;
            cmds.extend(more);
            None
        }
    };
    let views = model
        .ticket_list
        .views
        .data()
        .map_or(&[][..], Vec::as_slice);
    let projects = model.projects.data().map(Vec::as_slice);
    let restored = restore(
        entry.as_ref(),
        views,
        projects,
        model.default_project.as_deref(),
    );
    if startup.store.is_some() {
        model.ticket_list.saved = Some(restored.dir_state());
    }
    cmds.push(crate::pages::tickets_list::restore(&mut model, restored));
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
            store: None,
            saved: Ok(None),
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

    fn with_state(saved: Result<Option<DirState>, String>) -> Startup {
        let mut s = startup(Ok(Some("uruk".into())));
        s.views.push(view("v2", "Ready", "is:ready", "b"));
        s.store = Some(StateStore {
            path: "/unused/urukui-state.json".into(),
            dir: "/launch".into(),
        });
        s.saved = saved;
        s
    }

    fn answer(model: Model, q: &str, result: Result<usize, &str>) -> (Model, Vec<Cmd>) {
        let result = result
            .map(|n| (crate::test_support::rows(n), n as u32))
            .map_err(str::to_string);
        let msg = DataMsg::TicketsQueried {
            target: crate::msg::QueryTarget::List,
            q: q.into(),
            offset: 0,
            result,
        };
        update(model, Msg::Data(Box::new(msg)))
    }

    fn saves(cmds: &[Cmd]) -> Vec<&DirState> {
        cmds.iter()
            .filter_map(|c| match c {
                Cmd::SaveState(s) => Some(s),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn a_saved_entry_is_the_first_query_and_launch_writes_nothing() {
        let entry = DirState {
            project: None,
            view: Some("v2".into()),
            query: "is:ready type:bug".into(),
        };
        let (model, cmds) = initial_model(with_state(Ok(Some(entry))));
        assert_eq!(list_queries(&cmds), ["is:ready type:bug"]);
        let (model, cmds) = answer(model, "is:ready type:bug", Ok(2));
        assert!(saves(&cmds).is_empty(), "restoring is not a change");
        assert_eq!(model.ticket_list.active_view.as_ref().unwrap().id, "v2");
        assert!(model.ticket_list.is_modified());
        let (model, cmds) = crate::pages::tickets_list::pick_scope(model, Some("uruk".into()));
        let (_, cmds2) = answer(model, list_queries(&cmds)[0], Ok(1));
        let want = DirState {
            project: Some("uruk".into()),
            view: Some("v2".into()),
            query: "is:ready type:bug".into(),
        };
        assert_eq!(saves(&cmds2), [&want]);
    }

    #[test]
    fn a_pick_before_the_restored_answer_keeps_its_query_view_and_fallback() {
        let entry = DirState {
            project: Some("alpha".into()),
            view: Some("v2".into()),
            query: "type:task".into(),
        };
        let mut s = with_state(Ok(Some(entry)));
        s.projects = Ok(["alpha", "web"]
            .map(|k| ProjectChoice {
                key: k.into(),
                name: k.into(),
            })
            .to_vec());
        let (model, cmds) = initial_model(s);
        assert_eq!(list_queries(&cmds), ["type:task project:alpha"]);
        let (model, cmds) = crate::pages::tickets_list::pick_scope(model, Some("web".into()));
        assert_eq!(list_queries(&cmds), ["type:task project:web"]);
        let requested = model.ticket_list.requested.as_ref().unwrap();
        assert_eq!(requested.view.as_ref().unwrap().id, "v2");
        assert_eq!(requested.fallback.as_deref(), Some("is:ready"));
        let (model, cmds) = answer(model, "type:task project:web", Ok(1));
        let want = DirState {
            project: Some("web".into()),
            view: Some("v2".into()),
            query: "type:task".into(),
        };
        assert_eq!(saves(&cmds), [&want]);
        assert_eq!(model.ticket_list.active_view.as_ref().unwrap().id, "v2");
    }

    #[test]
    fn a_corrupt_file_shows_its_error_and_starts_on_the_default() {
        let err = "state file /x/urukui-state.json: expected value".to_string();
        let (model, cmds) = initial_model(with_state(Err(err.clone())));
        assert_eq!(model.banner.as_ref().unwrap().message, err);
        assert_eq!(list_queries(&cmds), ["is:open project:uruk"]);
        let (_, cmds) = answer(model, "is:open project:uruk", Ok(1));
        assert!(saves(&cmds).is_empty(), "the file is left alone");
    }

    #[test]
    fn a_rejected_restored_query_falls_back_to_its_view() {
        let entry = DirState {
            project: Some("uruk".into()),
            view: Some("v1".into()),
            query: "bogus:".into(),
        };
        let (model, cmds) = initial_model(with_state(Ok(Some(entry))));
        assert_eq!(list_queries(&cmds), ["bogus: project:uruk"]);
        let (model, cmds) = answer(model, "bogus: project:uruk", Err("invalid_argument: bogus"));
        assert_eq!(
            model.banner.as_ref().unwrap().message,
            "invalid_argument: bogus"
        );
        assert_eq!(list_queries(&cmds), ["is:open project:uruk"]);
        let (model, cmds) = answer(model, "is:open project:uruk", Ok(3));
        assert_eq!(model.ticket_list.query, "is:open");
        assert_eq!(saves(&cmds)[0].query, "is:open");
    }

    #[test]
    fn without_a_store_nothing_is_saved() {
        let (model, _) = initial_model(startup(Ok(Some("uruk".into()))));
        let (model, cmds) = crate::pages::tickets_list::pick_scope(model, None);
        let (_, cmds) = answer(model, list_queries(&cmds)[0], Ok(1));
        assert!(saves(&cmds).is_empty());
    }

    #[test]
    fn a_failed_resolve_starts_unscoped_with_the_error_shown() {
        let (model, cmds) = initial_model(startup(Err("unreachable".into())));
        assert_eq!(list_queries(&cmds), ["is:open"]);
        assert_eq!(model.banner.unwrap().message, "unreachable");
    }
}
