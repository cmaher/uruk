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
    AddActivity, ChangeKind, CreateTicket, Edge, EdgeDirection, EdgeKind, Feature, FeatureCounts,
    PlanStatus, Project, QueueItem, Rank, Repo, Roadmap, Ticket, TicketCounts, TicketDetail,
    TicketStatus, TicketType, UpdateFeature, UpdateSettings, UpdateTicket, View,
};
use urukui::client::{ClientError, EventBytes, UrukClient};
use urukui::remote::{self, Target};
use urukui::sse::{SseParser, parse_change};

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
    exercise_project(c, key, home).await;

    let (roadmap, feature) = exercise_planning(c, key).await;
    let events = c.events().await.unwrap();
    let child = exercise_tickets(c, key, &feature.id).await;
    wait_for_event(events, ChangeKind::Ticket, &child).await;

    let feature = c.get_feature(&feature.id).await.unwrap();
    let one_closed = TicketCounts {
        open: 0,
        in_progress: 0,
        in_review: 0,
        to_verify: 0,
        closed: 1,
    };
    assert_eq!(feature.ticket_counts, one_closed);
    let roadmap = c.get_roadmap(&roadmap.id).await.unwrap();
    assert_eq!(roadmap.ticket_counts, one_closed);
    let counts = FeatureCounts {
        backlog: 1,
        in_progress: 1,
        ..FeatureCounts::default()
    };
    assert_eq!(roadmap.feature_counts, counts);

    exercise_queue(c, key).await;
    exercise_counts(c, key).await;
    exercise_views_and_settings(c, key).await;
    exercise_archive(c, key).await;
}

/// A queue: add, list, rank, remove and the queue names.
async fn exercise_queue(c: &UrukClient, key: &str) {
    let mut ids = Vec::new();
    for title in ["q1", "q2", "q3"] {
        let t: TicketDetail = post(
            c,
            &["api", "tickets"],
            json!({"project": key, "title": title}),
        )
        .await;
        ids.push(t.ticket.id);
    }
    let queue = format!("tui-{key}");
    let queue = queue.as_str();
    for id in &ids {
        let added = c.add_queue_item(queue, id).await.unwrap();
        assert_eq!(added[0].id, *id);
    }
    let order = |items: Vec<QueueItem>| items.into_iter().map(|i| i.id).collect::<Vec<_>>();
    let items = c.list_queue_items(queue).await.unwrap();
    assert_eq!(
        items.iter().map(|i| i.position).collect::<Vec<_>>(),
        [1, 2, 3]
    );
    assert_eq!(items[0].title, "q1");
    assert_eq!(items[0].status, TicketStatus::Open);
    assert_eq!(items[0].project, key);
    assert_eq!(items[0].counts.ready, 1);
    let ranked = c
        .rank_queue_item(queue, &ids[2], &Rank::Before(ids[0].clone()))
        .await
        .unwrap();
    let want = vec![ids[2].clone(), ids[0].clone(), ids[1].clone()];
    assert_eq!(order(ranked), want);
    let names = c.list_queues().await.unwrap();
    let ours = names
        .iter()
        .find(|q| q.name == queue)
        .expect("queue listed");
    assert_eq!(ours.items, 3);
    let rest = c.remove_queue_item(queue, &ids[0]).await.unwrap();
    assert_eq!(order(rest), [ids[2].clone(), ids[1].clone()]);
    assert_eq!(
        order(c.list_queue_items(queue).await.unwrap()),
        [ids[2].clone(), ids[1].clone()]
    );
}

/// A project with a root and a repo: list, resolve_cwd, and a ticket with repo and branch.
async fn exercise_project(c: &UrukClient, key: &str, home: &Path) {
    let root = home.join(format!("root-{key}"));
    std::fs::create_dir_all(root.join("sub")).unwrap();
    std::fs::create_dir_all(root.join("app/deep")).unwrap();
    let root_str = root.to_str().unwrap().to_string();
    let project: Project = post(
        c,
        &["api", "projects"],
        json!({"key": key, "root_dir": root}),
    )
    .await;
    assert_eq!(project.key, key);
    assert_eq!(project.root_dir.as_deref(), Some(root_str.as_str()));
    assert_eq!(project.archived_at, None);
    let listed = c.list_projects().await.unwrap();
    let listed = listed.iter().find(|p| p.key == key).unwrap();
    assert_eq!(
        (listed.root_dir.as_deref(), listed.archived_at.as_deref()),
        (Some(root_str.as_str()), None)
    );
    let repo: Repo = post(
        c,
        &["api", "projects", key, "repos"],
        json!({"name": "app", "path": "app"}),
    )
    .await;
    let expected = Repo {
        project: key.into(),
        name: "app".into(),
        path: "app".into(),
    };
    assert_eq!(repo, expected);

    let in_root = c
        .resolve_cwd(root.join("sub").to_str().unwrap())
        .await
        .unwrap()
        .unwrap();
    assert_eq!((in_root.project.key.as_str(), in_root.repo), (key, None));
    let in_repo = c
        .resolve_cwd(root.join("app/deep").to_str().unwrap())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        (in_repo.project.key.as_str(), in_repo.repo),
        (key, Some(expected))
    );
    assert_eq!(c.resolve_cwd("/").await.unwrap(), None);

    let body = json!({"project": key, "title": "in repo", "repo": "app", "branch": "feat-x"});
    let created: TicketDetail = post(c, &["api", "tickets"], body).await;
    let fetched = c.get_ticket(&created.ticket.id).await.unwrap();
    for t in [&created.ticket, &fetched.ticket] {
        assert_known_ticket(t);
        assert_eq!(
            (t.repo.as_deref(), t.branch.as_deref()),
            (Some("app"), Some("feat-x"))
        );
    }
}

/// Distinct non-zero feature counts per status and ticket counts per status.
async fn exercise_counts(c: &UrukClient, key: &str) {
    let stats: Roadmap = post(
        c,
        &["api", "roadmaps"],
        json!({"title": format!("{key} stats")}),
    )
    .await;
    let statuses = ["backlog", "planned", "in_progress", "completed", "canceled"];
    let mut first = None;
    for (n, status) in statuses.iter().enumerate() {
        for _ in 0..=n {
            let body = json!({"title": status, "status": status, "roadmap": stats.id});
            let f: Feature = post(c, &["api", "features"], body).await;
            first.get_or_insert(f.id);
        }
    }
    let feature = first.unwrap();
    for (n, status) in ["open", "in_progress", "in_review", "closed"]
        .iter()
        .enumerate()
    {
        for _ in 0..=n {
            let body = json!({"project": key, "title": status, "feature": feature});
            let t: TicketDetail = post(c, &["api", "tickets"], body).await;
            let _: TicketDetail = c
                .call(
                    Method::PATCH,
                    &["api", "tickets", &t.ticket.id],
                    &[],
                    Some(&json!({"status": status})),
                )
                .await
                .unwrap();
        }
    }
    let tickets = TicketCounts {
        open: 1,
        in_progress: 2,
        in_review: 3,
        to_verify: 0,
        closed: 4,
    };
    assert_eq!(
        c.get_feature(&feature).await.unwrap().ticket_counts,
        tickets
    );
    let stats = c.get_roadmap(&stats.id).await.unwrap();
    assert_eq!(stats.ticket_counts, tickets);
    let features = FeatureCounts {
        backlog: 1,
        planned: 2,
        in_progress: 3,
        completed: 4,
        canceled: 5,
    };
    assert_eq!(stats.feature_counts, features);
    for f in c.list_features(Some(&stats.id)).await.unwrap() {
        assert_ne!(f.status, PlanStatus::Unknown, "{}", f.id);
    }
    for r in c.list_roadmaps(None).await.unwrap() {
        assert_ne!(r.status, PlanStatus::Unknown, "{}", r.id);
    }
}

/// Archiving sets `archived_at`.
async fn exercise_archive(c: &UrukClient, key: &str) {
    let archived: Project = c
        .call(
            Method::PATCH,
            &["api", "projects", key],
            &[],
            Some(&json!({"archived": true})),
        )
        .await
        .unwrap();
    assert!(archived.archived_at.is_some());
    let listed = c.list_projects().await.unwrap();
    let listed = listed.iter().find(|p| p.key == key).unwrap();
    assert_eq!(listed.archived_at, archived.archived_at);
}

fn assert_known_ticket(t: &Ticket) {
    assert_ne!(t.ticket_type, TicketType::Unknown, "{}", t.id);
    assert_ne!(t.status, TicketStatus::Unknown, "{}", t.id);
}

/// Roadmaps and features: list (with filters), get, update, rank.
async fn exercise_planning(c: &UrukClient, key: &str) -> (Roadmap, Feature) {
    let top: Roadmap = post(
        c,
        &["api", "roadmaps"],
        json!({"title": format!("{key} top"), "project": key}),
    )
    .await;
    assert_eq!(top.project.as_deref(), Some(key));
    assert_eq!(top.id, format!("{key}-R1"));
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
    let f2 = c.get_feature(&features[1]).await.unwrap();
    assert_eq!(f2.status, PlanStatus::Backlog);
    assert_eq!(f2.id, format!("{key}-F2"));

    // Moved to General: a new ID, and the old one still finds it.
    let general = json!({"project": null});
    let path = ["api", "features", features[1].as_str()];
    let moved: Feature = c
        .call(Method::PATCH, &path, &[], Some(&general))
        .await
        .unwrap();
    assert_eq!(moved.project, None);
    assert!(moved.id.starts_with("F-"), "{}", moved.id);
    assert_eq!(c.get_feature(&features[1]).await.unwrap(), moved);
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
    assert_known_ticket(&parent.ticket);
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
    let q = format!("parent:{} status:all sort:rank", parent.ticket.id);
    let order = |page: urukui::api::TicketQueryResponse| {
        page.tickets.iter().for_each(assert_known_ticket);
        let ids: Vec<_> = page.tickets.into_iter().map(|t| t.id).collect();
        (page.total, ids)
    };
    let before = c
        .rank_ticket(&kids[1], &Rank::Before(kids[0].clone()))
        .await
        .unwrap();
    assert_eq!(before.ticket.id, kids[1]);
    let swapped = vec![kids[1].clone(), kids[0].clone()];
    assert_eq!(
        order(c.query_tickets(&q, 100, 0).await.unwrap()),
        (2, swapped)
    );
    let after = c
        .rank_ticket(&kids[1], &Rank::After(kids[0].clone()))
        .await
        .unwrap();
    assert_eq!(after.ticket.id, kids[1]);
    assert_eq!(
        order(c.query_tickets(&q, 100, 0).await.unwrap()),
        (2, kids.clone())
    );
    assert_eq!(
        order(c.query_tickets(&q, 1, 1).await.unwrap()),
        (2, vec![kids[1].clone()])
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
    assert_known_ticket(&detail.ticket);
    assert_eq!(detail.ticket.parent.as_deref(), Some(parent));
    assert!(detail.ticket.blocked);
    assert_eq!(detail.meta.get("ref").map(String::as_str), Some("x"));
    assert!(
        detail
            .activities
            .iter()
            .any(|a| a.author == "tester" && a.message == "hello")
    );
    let blocks = |direction, other: &str| Edge {
        kind: EdgeKind::Blocks,
        direction,
        other: other.into(),
    };
    assert_eq!(detail.edges, vec![blocks(EdgeDirection::Incoming, other)]);
    let blocker = c.get_ticket(other).await.unwrap();
    assert_eq!(blocker.edges, vec![blocks(EdgeDirection::Outgoing, child)]);
}

async fn exercise_views_and_settings(c: &UrukClient, key: &str) {
    let name = format!("{key} tickets");
    let view: View = post(
        c,
        &["api", "views"],
        json!({"name": name, "query": format!("project:{key} status:all"), "columns": ["id", "title", "status"]}),
    )
    .await;
    assert_eq!(view.columns, vec!["id", "title", "status"]);
    assert!(!view.rank.is_empty());
    let views = c.list_views().await.unwrap();
    assert_eq!(views.iter().filter(|v| *v == &view).count(), 1);
    assert!(
        views.windows(2).all(|w| w[0].rank < w[1].rank),
        "views not in rank order"
    );
    let page = c.query_tickets(&view.query, 100, 0).await.unwrap();
    // 3 from exercise_tickets, 1 in the repo, 3 for the queue, 10 for the ticket counts.
    assert_eq!(page.total, 17);
    assert!(page.tickets.iter().all(|t| t.project == key));
    match c.query_tickets("status:", 10, 0).await {
        Err(ClientError::Api(e)) => assert_eq!(e.code, "invalid_argument"),
        other => panic!("expected a query parse error, got {other:?}"),
    }

    let dark = UpdateSettings {
        theme: Some(Some("dark".into())),
    };
    let events = c.events().await.unwrap();
    assert_eq!(
        c.update_settings(&dark).await.unwrap().theme.as_deref(),
        Some("dark")
    );
    assert_eq!(
        c.get_settings().await.unwrap().theme.as_deref(),
        Some("dark")
    );
    wait_for_event(events, ChangeKind::Settings, "theme").await;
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

/// Reads the event stream through the TUI's parser until a `kind` event
/// naming `id` arrives (bounded).
async fn wait_for_event(mut events: EventBytes, kind: ChangeKind, id: &str) {
    let mut parser = SseParser::new();
    let mut seen = Vec::new();
    let found = tokio::time::timeout(EVENT_TIMEOUT, async {
        while let Some(chunk) = events.next().await {
            let batch = parser.feed(&chunk.unwrap());
            let hit = batch.iter().map(|d| parse_change(d)).any(|event| {
                assert!(
                    !matches!(event.kind, ChangeKind::Unknown | ChangeKind::Reset),
                    "{event:?}"
                );
                event.kind == kind && event.ids.iter().any(|i| i == id)
            });
            if hit {
                return true;
            }
            seen.extend(batch);
        }
        false
    })
    .await;
    assert_eq!(found, Ok(true), "no {kind:?} event for {id} in {seen:?}");
}
