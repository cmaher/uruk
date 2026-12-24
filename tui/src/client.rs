//! HTTP/JSON client for uruk-server, over the local Unix socket or a remote URL.
//!
//! Envelope handling and error messages follow `packages/cli/src/client.ts`
//! and `transport.ts`: `{data}` becomes `Ok(T)`, `{error:{code,message}}`
//! becomes [`ApiError`], and anything else is a typed client error.

use std::error::Error as StdError;
use std::fmt;
use std::pin::Pin;
use std::time::Duration;

use futures_util::{Stream, StreamExt};
use reqwest::{Method, StatusCode};
use serde::Serialize;
use serde::de::DeserializeOwned;
use url::Url;

use crate::api::{
    Activity, AddActivity, AddQueueItems, AddedQueueItems, CreateTicket, Feature, Project,
    QueueItem, QueueName, Rank, ResolveCwd, Roadmap, TicketDetail, TicketQueryResponse, UiSettings,
    UpdateFeature, UpdateRoadmap, UpdateSettings, UpdateTicket, View,
};
use crate::remote::Target;

/// How long one request may take, as in the CLI.
pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(30);

/// The server answered with an error envelope.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApiError {
    pub code: String,
    pub message: String,
    pub status: u16,
}

/// Why a call failed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ClientError {
    /// The server answered with an error envelope.
    Api(ApiError),
    /// No answer: not running, refused, timed out, or the connection broke.
    Unreachable(String),
    /// An answer that is not a well-formed envelope of the expected shape.
    Malformed(String),
}

impl fmt::Display for ClientError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ClientError::Api(e) => write!(f, "{}: {}", e.code, e.message),
            ClientError::Unreachable(m) | ClientError::Malformed(m) => f.write_str(m),
        }
    }
}

impl StdError for ClientError {}

/// A stream of raw `text/event-stream` bytes from `GET /api/events`.
pub type EventBytes = Pin<Box<dyn Stream<Item = Result<Vec<u8>, ClientError>> + Send>>;

/// Client for the contract routes. Cheap to clone.
#[derive(Debug, Clone)]
pub struct UrukClient {
    http: reqwest::Client,
    base: Url,
    label: String,
    is_socket: bool,
    timeout: Duration,
}

impl UrukClient {
    pub fn new(target: &Target) -> Result<Self, ClientError> {
        let builder = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(DEFAULT_TIMEOUT);
        let (builder, base) = match target {
            Target::Socket(path) => (
                builder.unix_socket(path.as_path()),
                Url::parse("http://localhost/").expect("static URL parses"),
            ),
            Target::Url(url) => (builder, url.clone()),
        };
        let http = builder
            .build()
            .map_err(|e| ClientError::Unreachable(format!("cannot build HTTP client: {e}")))?;
        Ok(Self {
            http,
            base,
            label: target.label(),
            is_socket: matches!(target, Target::Socket(_)),
            timeout: DEFAULT_TIMEOUT,
        })
    }

    /// Where requests go: the socket path or the remote origin.
    pub fn label(&self) -> &str {
        &self.label
    }

    /// One call: `segments` form the path under the origin (each is
    /// percent-encoded), `query` is appended, `body` is sent as JSON.
    pub async fn call<T: DeserializeOwned, B: Serialize + ?Sized>(
        &self,
        method: Method,
        segments: &[&str],
        query: &[(&str, &str)],
        body: Option<&B>,
    ) -> Result<T, ClientError> {
        let mut req = self
            .http
            .request(method, self.url(segments, query))
            .timeout(self.timeout);
        if let Some(body) = body {
            req = req.json(body);
        }
        let res = req.send().await.map_err(|e| self.unreachable(&e))?;
        let status = res.status();
        let text = res.text().await.map_err(|e| self.unreachable(&e))?;
        self.parse(status, &text)
    }

    fn url(&self, segments: &[&str], query: &[(&str, &str)]) -> Url {
        let mut url = self.base.clone();
        url.path_segments_mut()
            .expect("http URLs have path segments")
            .clear()
            .extend(segments);
        if !query.is_empty() {
            url.query_pairs_mut().extend_pairs(query);
        }
        url
    }

    fn parse<T: DeserializeOwned>(&self, status: StatusCode, text: &str) -> Result<T, ClientError> {
        if status != StatusCode::OK {
            return Err(self.status_error(status, text));
        }
        let data = match serde_json::from_str(text).ok() {
            Some(serde_json::Value::Object(mut obj)) if obj.contains_key("data") => {
                obj.remove("data").unwrap_or_default()
            }
            _ => return Err(self.malformed(text)),
        };
        serde_json::from_value(data).map_err(|e| self.malformed(&e.to_string()))
    }

    /// A non-200 answer: the error envelope, else a malformed response.
    fn status_error(&self, status: StatusCode, text: &str) -> ClientError {
        let json: Option<serde_json::Value> = serde_json::from_str(text).ok();
        match json.as_ref().and_then(error_envelope) {
            Some((code, message)) => ClientError::Api(ApiError {
                code,
                message,
                status: status.as_u16(),
            }),
            None => self.malformed(&format!("HTTP {}: {text}", status.as_u16())),
        }
    }

    fn malformed(&self, text: &str) -> ClientError {
        let snippet: String = text.trim().chars().take(200).collect();
        ClientError::Malformed(format!("malformed response from {}: {snippet}", self.label))
    }

    /// The CLI's messages for a request that got no answer.
    fn unreachable(&self, err: &reqwest::Error) -> ClientError {
        let label = &self.label;
        if err.is_timeout() {
            let secs = self.timeout.as_secs();
            return ClientError::Unreachable(format!(
                "uruk-server did not respond within {secs}s at {label}"
            ));
        }
        if self.is_socket && socket_absent(err) {
            return ClientError::Unreachable(format!(
                "uruk-server not running at {label}; start it with `uruk server`"
            ));
        }
        ClientError::Unreachable(format!(
            "uruk-server not reachable at {label}: {}",
            root_cause(err)
        ))
    }

    // ── Routes ──────────────────────────────────────────────────────────

    pub async fn get_settings(&self) -> Result<UiSettings, ClientError> {
        self.get(&["api", "settings"], &[]).await
    }

    pub async fn update_settings(&self, req: &UpdateSettings) -> Result<UiSettings, ClientError> {
        self.send(Method::PATCH, &["api", "settings"], req).await
    }

    pub async fn list_views(&self) -> Result<Vec<View>, ClientError> {
        self.get(&["api", "views"], &[]).await
    }

    pub async fn list_projects(&self) -> Result<Vec<Project>, ClientError> {
        self.get(&["api", "projects"], &[]).await
    }

    /// The project whose root contains `cwd`, or `None`.
    pub async fn resolve_cwd(&self, cwd: &str) -> Result<Option<ResolveCwd>, ClientError> {
        self.get(&["api", "resolve"], &[("cwd", cwd)]).await
    }

    /// One page of a query-language search; `q` is sent unchanged.
    pub async fn query_tickets(
        &self,
        q: &str,
        limit: u32,
        offset: u32,
    ) -> Result<TicketQueryResponse, ClientError> {
        let (limit, offset) = (limit.to_string(), offset.to_string());
        let query = [("q", q), ("limit", &limit), ("offset", &offset)];
        self.get(&["api", "tickets", "query"], &query).await
    }

    pub async fn get_ticket(&self, id: &str) -> Result<TicketDetail, ClientError> {
        self.get(&["api", "tickets", id], &[]).await
    }

    pub async fn create_ticket(&self, req: &CreateTicket) -> Result<TicketDetail, ClientError> {
        self.send(Method::POST, &["api", "tickets"], req).await
    }

    pub async fn update_ticket(
        &self,
        id: &str,
        req: &UpdateTicket,
    ) -> Result<TicketDetail, ClientError> {
        self.send(Method::PATCH, &["api", "tickets", id], req).await
    }

    pub async fn rank_ticket(&self, id: &str, rank: &Rank) -> Result<TicketDetail, ClientError> {
        self.send(Method::POST, &["api", "tickets", id, "rank"], rank)
            .await
    }

    pub async fn add_activity(&self, id: &str, req: &AddActivity) -> Result<Activity, ClientError> {
        self.send(Method::POST, &["api", "tickets", id, "activities"], req)
            .await
    }

    /// Features in rank order, optionally only those under `roadmap`.
    pub async fn list_features(&self, roadmap: Option<&str>) -> Result<Vec<Feature>, ClientError> {
        let query: Vec<(&str, &str)> = roadmap.map(|r| ("roadmap", r)).into_iter().collect();
        self.get(&["api", "features"], &query).await
    }

    pub async fn get_feature(&self, id: &str) -> Result<Feature, ClientError> {
        self.get(&["api", "features", id], &[]).await
    }

    pub async fn update_feature(
        &self,
        id: &str,
        req: &UpdateFeature,
    ) -> Result<Feature, ClientError> {
        self.send(Method::PATCH, &["api", "features", id], req)
            .await
    }

    pub async fn rank_feature(&self, id: &str, rank: &Rank) -> Result<Feature, ClientError> {
        self.send(Method::POST, &["api", "features", id, "rank"], rank)
            .await
    }

    /// Roadmaps in rank order, optionally only the children of `parent`.
    pub async fn list_roadmaps(&self, parent: Option<&str>) -> Result<Vec<Roadmap>, ClientError> {
        let query: Vec<(&str, &str)> = parent.map(|p| ("parent", p)).into_iter().collect();
        self.get(&["api", "roadmaps"], &query).await
    }

    pub async fn get_roadmap(&self, id: &str) -> Result<Roadmap, ClientError> {
        self.get(&["api", "roadmaps", id], &[]).await
    }

    pub async fn update_roadmap(
        &self,
        id: &str,
        req: &UpdateRoadmap,
    ) -> Result<Roadmap, ClientError> {
        self.send(Method::PATCH, &["api", "roadmaps", id], req)
            .await
    }

    pub async fn rank_roadmap(&self, id: &str, rank: &Rank) -> Result<Roadmap, ClientError> {
        self.send(Method::POST, &["api", "roadmaps", id, "rank"], rank)
            .await
    }

    /// Queues with at least one item; one whose items are all closed is listed
    /// with `items: 0`.
    pub async fn list_queues(&self) -> Result<Vec<QueueName>, ClientError> {
        self.get(&["api", "queues"], &[]).await
    }

    /// A queue's items in order (closed tickets are left out).
    pub async fn list_queue_items(&self, name: &str) -> Result<Vec<QueueItem>, ClientError> {
        self.get(&["api", "queues", name], &[]).await
    }

    /// Adds `ticket` at the end of the queue; returns the added items.
    pub async fn add_queue_item(
        &self,
        name: &str,
        ticket: &str,
    ) -> Result<Vec<QueueItem>, ClientError> {
        let body = AddQueueItems {
            tickets: vec![ticket.to_string()],
        };
        let added: AddedQueueItems = self
            .send(Method::POST, &["api", "queues", name, "items"], &body)
            .await?;
        Ok(added.items)
    }

    /// Removes `ticket` from the queue; returns the remaining items.
    pub async fn remove_queue_item(
        &self,
        name: &str,
        ticket: &str,
    ) -> Result<Vec<QueueItem>, ClientError> {
        let segments = ["api", "queues", name, "items", ticket];
        self.call(Method::DELETE, &segments, &[], None::<&()>).await
    }

    /// Moves `ticket` directly before or after another item; returns the items.
    pub async fn rank_queue_item(
        &self,
        name: &str,
        ticket: &str,
        rank: &Rank,
    ) -> Result<Vec<QueueItem>, ClientError> {
        let segments = ["api", "queues", name, "items", ticket, "rank"];
        self.send(Method::POST, &segments, rank).await
    }

    /// Opens `GET /api/events` and returns its raw bytes. No overall timeout:
    /// the stream lives until the server or the caller drops it.
    pub async fn events(&self) -> Result<EventBytes, ClientError> {
        let res = self
            .http
            .get(self.url(&["api", "events"], &[]))
            .send()
            .await
            .map_err(|e| self.unreachable(&e))?;
        let status = res.status();
        if status != StatusCode::OK {
            let text = res.text().await.map_err(|e| self.unreachable(&e))?;
            return Err(self.status_error(status, &text));
        }
        let this = self.clone();
        let stream = res
            .bytes_stream()
            .map(move |chunk| chunk.map(|b| b.to_vec()).map_err(|e| this.unreachable(&e)));
        Ok(Box::pin(stream))
    }

    async fn get<T: DeserializeOwned>(
        &self,
        segments: &[&str],
        query: &[(&str, &str)],
    ) -> Result<T, ClientError> {
        self.call(Method::GET, segments, query, None::<&()>).await
    }

    async fn send<T: DeserializeOwned, B: Serialize + ?Sized>(
        &self,
        method: Method,
        segments: &[&str],
        body: &B,
    ) -> Result<T, ClientError> {
        self.call(method, segments, &[], Some(body)).await
    }
}

/// `{"error": {"code", "message"}}` → `(code, message)`.
fn error_envelope(json: &serde_json::Value) -> Option<(String, String)> {
    let error = json.get("error")?;
    let code = error.get("code")?.as_str()?;
    let message = error.get("message")?.as_str()?;
    Some((code.to_string(), message.to_string()))
}

/// True when connecting failed because nothing listens on the socket
/// (ENOENT or ECONNREFUSED), the only cases the CLI calls "not running".
fn socket_absent(err: &(dyn StdError + 'static)) -> bool {
    let mut cur = Some(err);
    while let Some(e) = cur {
        if let Some(io) = e.downcast_ref::<std::io::Error>() {
            return matches!(
                io.kind(),
                std::io::ErrorKind::NotFound | std::io::ErrorKind::ConnectionRefused
            );
        }
        cur = e.source();
    }
    false
}

/// The innermost error's message (reqwest wraps the OS error several times).
fn root_cause(err: &(dyn StdError + 'static)) -> String {
    let mut cur = err;
    while let Some(next) = cur.source() {
        cur = next;
    }
    cur.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn socket_client(path: &std::path::Path) -> UrukClient {
        UrukClient::new(&Target::Socket(path.to_path_buf())).unwrap()
    }

    #[tokio::test]
    async fn missing_socket_gives_the_cli_message() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("server.sock");
        let err = socket_client(&path).get_settings().await.unwrap_err();
        assert_eq!(
            err,
            ClientError::Unreachable(format!(
                "uruk-server not running at {}; start it with `uruk server`",
                path.display()
            ))
        );
    }

    #[tokio::test]
    async fn other_socket_errors_are_not_reachable() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let locked = dir.path().join("locked");
        std::fs::create_dir(&locked).unwrap();
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o000)).unwrap();
        let path = locked.join("server.sock");
        let err = socket_client(&path).get_settings().await.unwrap_err();
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o700)).unwrap();
        let prefix = format!("uruk-server not reachable at {}: ", path.display());
        assert!(err.to_string().starts_with(&prefix), "{err}");
    }

    #[tokio::test]
    async fn refused_socket_is_not_running() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("server.sock");
        // A socket file nobody listens on: connecting is refused.
        drop(std::os::unix::net::UnixListener::bind(&path).unwrap());
        let err = socket_client(&path).get_settings().await.unwrap_err();
        let msg = format!(
            "uruk-server not running at {}; start it with `uruk server`",
            path.display()
        );
        assert_eq!(err, ClientError::Unreachable(msg));
    }

    #[tokio::test]
    async fn refused_remote_is_not_reachable() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let url = Url::parse(&format!("http://127.0.0.1:{port}")).unwrap();
        let err = UrukClient::new(&Target::Url(url))
            .unwrap()
            .list_views()
            .await
            .unwrap_err();
        let prefix = format!("uruk-server not reachable at http://127.0.0.1:{port}: ");
        assert!(err.to_string().starts_with(&prefix), "{err}");
    }

    #[test]
    fn envelopes_parse_into_data_api_errors_or_malformed() {
        let client = socket_client(std::path::Path::new("/tmp/x.sock"));
        let ok: UiSettings = client
            .parse(StatusCode::OK, r#"{"data":{"theme":"dark"}}"#)
            .unwrap();
        assert_eq!(ok.theme.as_deref(), Some("dark"));

        let err = client
            .parse::<UiSettings>(
                StatusCode::NOT_FOUND,
                r#"{"error":{"code":"not_found","message":"no ticket x-1"}}"#,
            )
            .unwrap_err();
        let api = ApiError {
            code: "not_found".into(),
            message: "no ticket x-1".into(),
            status: 404,
        };
        assert_eq!(err, ClientError::Api(api));
        assert_eq!(err.to_string(), "not_found: no ticket x-1");

        for (status, text) in [
            (StatusCode::BAD_GATEWAY, "<html>"),
            (StatusCode::OK, "not json"),
            (StatusCode::OK, r#"{"nodata":1}"#),
            (StatusCode::OK, r#"{"data":{"theme":7}}"#),
        ] {
            let err = client.parse::<UiSettings>(status, text).unwrap_err();
            assert!(
                matches!(&err, ClientError::Malformed(m) if m.starts_with("malformed response from /tmp/x.sock: ")),
                "{err:?}"
            );
        }
    }

    #[test]
    fn path_segments_are_encoded() {
        let client = socket_client(std::path::Path::new("/tmp/x.sock"));
        let url = client.url(&["api", "tickets", "a b/c"], &[("q", "status:all x&y")]);
        assert_eq!(
            url.as_str(),
            "http://localhost/api/tickets/a%20b%2Fc?q=status%3Aall+x%26y"
        );
    }
}
