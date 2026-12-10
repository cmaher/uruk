//! Contract test: the Rust client against the real workspace uruk-server.
//!
//! Starts `node packages/cli/dist/main.js server` on a temp `URUK_HOME` with
//! a free `http_port`, then seeds data and calls every client method over
//! both the Unix socket and loopback TCP.

use std::fs::File;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use reqwest::Method;
use serde_json::json;
use urukui::api::{
    AddActivity, ChangeEvent, ChangeKind, CreateTicket, EdgeKind, Feature, PlanStatus, Project,
    Rank, Roadmap, TicketStatus, TicketType, UpdateFeature, UpdateSettings, UpdateTicket, View,
};
use urukui::client::{ClientError, EventBytes, UrukClient};
use urukui::remote::{self, Target};

const START_TIMEOUT: Duration = Duration::from_secs(20);
const EVENT_TIMEOUT: Duration = Duration::from_secs(10);

/// A uruk-server child process; killed (and its home removed) on drop, also on panic.
struct Server {
    child: Child,
    home: tempfile::TempDir,
    port: u16,
}

impl Drop for Server {
    fn drop(&mut self) {
        // Kill can only fail if the child already exited; either way it is gone.
        if self.child.kill().is_ok() {
            let _ = self.child.wait();
        }
    }
}

impl Server {
    fn start() -> Server {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
        let cli = root.join("packages/cli/dist/main.js");
        assert!(
            cli.exists(),
            "{} is missing; run `pnpm typecheck` in the repo root first",
            cli.display()
        );
        let home = tempfile::tempdir().unwrap();
        let port = free_port();
        std::fs::write(
            home.path().join("config.toml"),
            format!("http_port = {port}\n"),
        )
        .unwrap();
        let log = File::create(home.path().join("server.log")).unwrap();
        let child = Command::new("node")
            .arg(&cli)
            .arg("server")
            .env("URUK_HOME", home.path())
            .env_remove("URUK_URL")
            .env_remove("OUTPUT_FORMAT")
            .env_remove("URUK_TIMEOUT_MS")
            .stdin(Stdio::null())
            .stdout(log.try_clone().unwrap())
            .stderr(log)
            .spawn()
            .expect("node must be on PATH to run the contract test");
        Server { child, home, port }
    }

    fn home(&self) -> PathBuf {
        self.home.path().canonicalize().unwrap()
    }

    fn log(&self) -> String {
        std::fs::read_to_string(self.home.path().join("server.log")).unwrap_or_default()
    }

    /// Polls until the server answers on `client` (bounded).
    async fn wait_ready(&mut self, client: &UrukClient) {
        let deadline = Instant::now() + START_TIMEOUT;
        loop {
            if let Some(status) = self.child.try_wait().unwrap() {
                panic!("uruk-server exited ({status}):\n{}", self.log());
            }
            match client.get_settings().await {
                Ok(_) => return,
                Err(e) if Instant::now() > deadline => {
                    panic!("uruk-server not ready: {e}\n{}", self.log())
                }
                Err(_) => tokio::time::sleep(Duration::from_millis(100)).await,
            }
        }
    }
}

/// A port the OS just handed out; the server binds it right after.
fn free_port() -> u16 {
    let probe = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    probe.local_addr().unwrap().port()
}

#[tokio::test(flavor = "multi_thread")]
async fn client_matches_the_server_over_socket_and_tcp() {
    let mut server = Server::start();
    let home = server.home();
    let home_str = home.to_str().unwrap().to_string();

    let socket = remote::resolve(|name| (name == "URUK_HOME").then(|| home_str.clone())).unwrap();
    assert_eq!(socket, Target::Socket(home.join("server.sock")));
    let origin = format!("http://127.0.0.1:{}", server.port);
    let tcp = remote::resolve(|name| match name {
        "URUK_HOME" => Some(home_str.clone()),
        "URUK_URL" => Some(origin.clone()),
        _ => None,
    })
    .unwrap();
    assert_eq!(tcp.label(), origin);

    let socket_client = UrukClient::new(&socket).unwrap();
    server.wait_ready(&socket_client).await;
    exercise(&socket_client, "sock", &home).await;
    exercise(&UrukClient::new(&tcp).unwrap(), "tcp", &home).await;
}

/// Seeds a project's worth of data through `c` and checks every client method.
async fn exercise(c: &UrukClient, key: &str, home: &Path) {
    let root = home.join(format!("root-{key}"));
    std::fs::create_dir_all(root.join("sub")).unwrap();
    let project: Project = post(
        c,
        &["api", "projects"],
        json!({"key": key, "root_dir": root}),
    )
    .await;
    assert_eq!(project.key, key);
    let projects = c.list_projects().await.unwrap();
    assert!(
        projects
            .iter()
            .any(|p| p.key == key && p.archived_at.is_none())
    );
    let resolved = c
        .resolve_cwd(root.join("sub").to_str().unwrap())
        .await
        .unwrap();
    assert_eq!(resolved.map(|r| r.project.key), Some(key.to_string()));
    assert_eq!(c.resolve_cwd("/").await.unwrap(), None);

    let (roadmap, feature) = exercise_planning(c, key).await;
    let events = c.events().await.unwrap();
    let child = exercise_tickets(c, key, &feature.id).await;
    wait_for_ticket_event(events, &child).await;

    let feature = c.get_feature(&feature.id).await.unwrap();
    assert_eq!(feature.ticket_counts.closed, 1);
    let roadmap = c.get_roadmap(&roadmap.id).await.unwrap();
    assert_eq!(roadmap.ticket_counts.closed, 1);
    assert_eq!(roadmap.feature_counts.in_progress, 1);

    exercise_views_and_settings(c, key).await;
}

/// Roadmaps and features: list (with filters), get, update, rank.
async fn exercise_planning(c: &UrukClient, key: &str) -> (Roadmap, Feature) {
    let top: Roadmap = post(
        c,
        &["api", "roadmaps"],
        json!({"title": format!("{key} top")}),
    )
    .await;
    let mut kids = Vec::new();
    for title in ["a", "b"] {
        let r: Roadmap = post(
            c,
            &["api", "roadmaps"],
            json!({"title": title, "parent": top.id}),
        )
        .await;
        kids.push(r.id);
    }
    let ids = |rs: Vec<Roadmap>| rs.into_iter().map(|r| r.id).collect::<Vec<_>>();
    assert_eq!(ids(c.list_roadmaps(Some(&top.id)).await.unwrap()), kids);
    let ranked = c
        .rank_roadmap(&kids[1], &Rank::Before(kids[0].clone()))
        .await
        .unwrap();
    assert_eq!(ranked.parent.as_deref(), Some(top.id.as_str()));
    let reordered = vec![kids[1].clone(), kids[0].clone()];
    assert_eq!(
        ids(c.list_roadmaps(Some(&top.id)).await.unwrap()),
        reordered
    );
    assert!(ids(c.list_roadmaps(None).await.unwrap()).contains(&top.id));
    let planned = UpdateFeature {
        status: Some(PlanStatus::Planned),
        ..UpdateFeature::default()
    };
    assert_eq!(
        c.update_roadmap(&kids[0], &planned).await.unwrap().status,
        PlanStatus::Planned
    );
    assert_eq!(
        c.get_roadmap(&kids[0]).await.unwrap().status,
        PlanStatus::Planned
    );

    let mut features = Vec::new();
    for title in ["f1", "f2"] {
        let f: Feature = post(
            c,
            &["api", "features"],
            json!({"title": title, "roadmap": top.id}),
        )
        .await;
        assert_eq!(f.roadmap.as_deref(), Some(top.id.as_str()));
        features.push(f.id);
    }
    let fids = |fs: Vec<Feature>| fs.into_iter().map(|f| f.id).collect::<Vec<_>>();
    assert_eq!(
        fids(c.list_features(Some(&top.id)).await.unwrap()),
        features
    );
    let ranked = c
        .rank_feature(&features[1], &Rank::Before(features[0].clone()))
        .await
        .unwrap();
    assert_eq!(ranked.roadmap.as_deref(), Some(top.id.as_str()));
    let reordered = vec![features[1].clone(), features[0].clone()];
    assert_eq!(
        fids(c.list_features(Some(&top.id)).await.unwrap()),
        reordered
    );
    assert!(fids(c.list_features(None).await.unwrap()).contains(&features[0]));
    let started = UpdateFeature {
        status: Some(PlanStatus::InProgress),
        ..UpdateFeature::default()
    };
    let feature = c.update_feature(&features[0], &started).await.unwrap();
    assert_eq!(feature.status, PlanStatus::InProgress);
    (top, c.get_feature(&features[0]).await.unwrap())
}

/// Tickets: create (with parent and feature), rank, query with paging, update,
/// force close, activity, and a detail with edges. Returns a child's id.
async fn exercise_tickets(c: &UrukClient, key: &str, feature: &str) -> String {
    let parent = c
        .create_ticket(&CreateTicket {
            project: key.into(),
            title: "Parent".into(),
            ticket_type: Some(TicketType::Design),
            feature: Some(feature.into()),
            body: Some("# Body".into()),
            ..CreateTicket::default()
        })
        .await
        .unwrap();
    assert_eq!(parent.ticket.ticket_type, TicketType::Design);
    assert_eq!(parent.ticket.feature.as_deref(), Some(feature));
    let mut kids = Vec::new();
    for title in ["one", "two"] {
        let req = CreateTicket {
            project: key.into(),
            title: title.into(),
            parent: Some(parent.ticket.id.clone()),
            priority: Some(1),
            ..CreateTicket::default()
        };
        let t = c.create_ticket(&req).await.unwrap();
        assert_eq!(t.ticket.parent.as_deref(), Some(parent.ticket.id.as_str()));
        kids.push(t.ticket.id);
    }
    c.rank_ticket(&kids[1], &Rank::Before(kids[0].clone()))
        .await
        .unwrap();
    let q = format!("parent:{} status:all sort:rank", parent.ticket.id);
    let page = c.query_tickets(&q, 100, 0).await.unwrap();
    assert_eq!(page.total, 2);
    let ids: Vec<_> = page.tickets.iter().map(|t| t.id.clone()).collect();
    assert_eq!(ids, vec![kids[1].clone(), kids[0].clone()]);
    let second = c.query_tickets(&q, 1, 1).await.unwrap();
    assert_eq!(
        (second.total, second.tickets[0].id.clone()),
        (2, kids[0].clone())
    );

    let progress = UpdateTicket {
        status: Some(TicketStatus::InProgress),
        ..UpdateTicket::default()
    };
    let updated = c.update_ticket(&kids[0], &progress).await.unwrap();
    assert_eq!(updated.ticket.status, TicketStatus::InProgress);
    let close = UpdateTicket {
        status: Some(TicketStatus::Closed),
        ..UpdateTicket::default()
    };
    match c.update_ticket(&parent.ticket.id, &close).await {
        Err(ClientError::Api(e)) => assert_eq!((e.code.as_str(), e.status), ("conflict", 409)),
        other => panic!("expected a conflict for open children, got {other:?}"),
    }
    let force = UpdateTicket {
        force: Some(true),
        ..close
    };
    let closed = c.update_ticket(&parent.ticket.id, &force).await.unwrap();
    assert_eq!(closed.ticket.status, TicketStatus::Closed);

    exercise_ticket_detail(c, &parent.ticket.id, &kids[0], &kids[1]).await;
    match c.get_ticket(&format!("{key}-999")).await {
        Err(ClientError::Api(e)) => assert_eq!((e.code.as_str(), e.status), ("not_found", 404)),
        other => panic!("expected not_found, got {other:?}"),
    }
    kids.swap_remove(0)
}

/// Activity, a block edge and meta on `child`, then its detail (blocked by `other`).
async fn exercise_ticket_detail(c: &UrukClient, parent: &str, child: &str, other: &str) {
    let activity = AddActivity {
        author: "tester".into(),
        message: "hello".into(),
    };
    assert_eq!(
        c.add_activity(child, &activity).await.unwrap().message,
        "hello"
    );
    let _: serde_json::Value = c
        .call(
            Method::POST,
            &["api", "tickets", child, "blocks", other],
            &[],
            None::<&()>,
        )
        .await
        .unwrap();
    let _: serde_json::Value = c
        .call(
            Method::PUT,
            &["api", "tickets", child, "meta", "ref"],
            &[],
            Some(&json!({"value": "x"})),
        )
        .await
        .unwrap();
    let detail = c.get_ticket(child).await.unwrap();
    assert_eq!(detail.ticket.parent.as_deref(), Some(parent));
    assert!(detail.ticket.blocked);
    assert_eq!(detail.meta.get("ref").map(String::as_str), Some("x"));
    assert!(
        detail
            .activities
            .iter()
            .any(|a| a.author == "tester" && a.message == "hello")
    );
    assert!(
        detail
            .edges
            .iter()
            .any(|e| e.kind == EdgeKind::Blocks && e.other == other)
    );
}

async fn exercise_views_and_settings(c: &UrukClient, key: &str) {
    let name = format!("{key} tickets");
    let view: View = post(
        c,
        &["api", "views"],
        json!({"name": name, "query": format!("project:{key} status:all")}),
    )
    .await;
    let views = c.list_views().await.unwrap();
    assert!(views.iter().any(|v| v.id == view.id && v.name == name));
    let page = c.query_tickets(&view.query, 100, 0).await.unwrap();
    assert_eq!(page.total, 3);
    assert!(page.tickets.iter().all(|t| t.project == key));
    match c.query_tickets("status:", 10, 0).await {
        Err(ClientError::Api(e)) => assert_eq!(e.code, "invalid_argument"),
        other => panic!("expected a query parse error, got {other:?}"),
    }

    let dark = UpdateSettings {
        theme: Some(Some("dark".into())),
    };
    assert_eq!(
        c.update_settings(&dark).await.unwrap().theme.as_deref(),
        Some("dark")
    );
    assert_eq!(
        c.get_settings().await.unwrap().theme.as_deref(),
        Some("dark")
    );
    let clear = UpdateSettings { theme: Some(None) };
    assert_eq!(c.update_settings(&clear).await.unwrap().theme, None);
}

async fn post<T: serde::de::DeserializeOwned>(
    c: &UrukClient,
    segments: &[&str],
    body: serde_json::Value,
) -> T {
    c.call(Method::POST, segments, &[], Some(&body))
        .await
        .unwrap()
}

/// Reads the event stream until a `ticket` event naming `id` arrives (bounded).
async fn wait_for_ticket_event(mut events: EventBytes, id: &str) {
    let mut buffer = String::new();
    let found = tokio::time::timeout(EVENT_TIMEOUT, async {
        while let Some(chunk) = events.next().await {
            buffer.push_str(&String::from_utf8(chunk.unwrap()).unwrap());
            let complete = &buffer[..buffer.rfind('\n').map_or(0, |i| i + 1)];
            let hit = complete
                .lines()
                .filter_map(|l| l.strip_prefix("data:"))
                .any(|data| {
                    let event: ChangeEvent = serde_json::from_str(data.trim()).unwrap();
                    event.kind == ChangeKind::Ticket && event.ids.iter().any(|i| i == id)
                });
            if hit {
                return true;
            }
        }
        false
    })
    .await;
    assert_eq!(found, Ok(true), "no ticket event for {id} in:\n{buffer}");
}
