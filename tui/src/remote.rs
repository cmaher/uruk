//! Where requests go: the local server's Unix socket or a remote server.
//!
//! Mirrors `packages/cli/src/remote.ts` (and the config loading it relies on
//! in `packages/server/src/config.ts`) so `urukui` and `uruk` always agree.

use std::fmt;
use std::path::{Path, PathBuf};

use serde::Deserialize;
use url::Url;

/// The server `urukui` talks to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Target {
    /// The local uruk-server's Unix socket.
    Socket(PathBuf),
    /// A remote uruk-server: a bare http(s) origin.
    Url(Url),
}

impl Target {
    /// Where requests go, for messages: the socket path or the origin.
    pub fn label(&self) -> String {
        match self {
            Target::Socket(path) => path.display().to_string(),
            Target::Url(url) => url.origin().ascii_serialization(),
        }
    }
}

/// Bad config or a bad remote URL; the message is the CLI's.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TargetError(pub String);

impl fmt::Display for TargetError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for TargetError {}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
#[allow(dead_code)] // the server's keys are accepted (as the CLI does) but unused here
struct ConfigFile {
    socket_path: Option<String>,
    db_path: Option<String>,
    http_port: Option<u16>,
    http_host: Option<String>,
    remote: Option<RemoteSection>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct RemoteSection {
    url: String,
}

/// Resolves the target from the process environment.
pub fn resolve_from_env() -> Result<Target, TargetError> {
    resolve(|name| std::env::var(name).ok())
}

/// `URUK_URL` wins; otherwise `[remote] url` in `$URUK_HOME/config.toml`;
/// otherwise the local socket (`socket_path`, default `$URUK_HOME/server.sock`).
/// `URUK_HOME` defaults to `~/.uruk`; a relative one resolves against the
/// current directory. Empty variables count as unset.
pub fn resolve(env: impl Fn(&str) -> Option<String>) -> Result<Target, TargetError> {
    let var = |name: &str| env(name).filter(|v| !v.is_empty());
    let user_home = PathBuf::from(var("HOME").unwrap_or_default());
    let home = uruk_home(&env)?;
    let path = home.join("config.toml");
    let config = load_config(&path)?;
    if let Some(url) = var("URUK_URL") {
        return valid_remote(&url, "URUK_URL").map(Target::Url);
    }
    if let Some(remote) = config.remote {
        let source = format!("[remote] url in {}", path.display());
        return valid_remote(&remote.url, &source).map(Target::Url);
    }
    let socket = config.socket_path.as_deref().unwrap_or("server.sock");
    Ok(Target::Socket(config_path(&user_home, &home, socket)))
}

/// `$URUK_HOME` from the process environment (see [`uruk_home`]).
pub fn uruk_home_from_env() -> Result<PathBuf, TargetError> {
    uruk_home(|name| std::env::var(name).ok())
}

/// `URUK_HOME` made absolute against the current directory, default
/// `~/.uruk`; empty variables count as unset.
pub fn uruk_home(env: impl Fn(&str) -> Option<String>) -> Result<PathBuf, TargetError> {
    let var = |name: &str| env(name).filter(|v| !v.is_empty());
    match var("URUK_HOME") {
        Some(h) => std::path::absolute(&h)
            .map_err(|e| TargetError(format!("cannot resolve URUK_HOME {h}: {e}"))),
        None => Ok(PathBuf::from(var("HOME").unwrap_or_default()).join(".uruk")),
    }
}

fn load_config(path: &Path) -> Result<ConfigFile, TargetError> {
    let text = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(ConfigFile::default()),
        Err(e) => return Err(invalid(path, &e.to_string())),
    };
    let raw: toml::Table = toml::from_str(&text).map_err(|e| invalid(path, e.message()))?;
    let has_token = raw
        .get("remote")
        .and_then(|r| r.as_table())
        .is_some_and(|r| r.contains_key("token"));
    if has_token {
        return Err(invalid(
            path,
            "[remote] token: authentication was removed from uruk; delete `token`",
        ));
    }
    let config = ConfigFile::deserialize(raw).map_err(|e| invalid(path, e.message()))?;
    if config.socket_path.as_deref() == Some("") {
        return Err(invalid(path, "socket_path must not be empty"));
    }
    Ok(config)
}

fn invalid(path: &Path, reason: &str) -> TargetError {
    TargetError(format!("invalid config {}: {reason}", path.display()))
}

/// `~/…` is under the user's home directory; other relative paths are under `home`.
fn config_path(user_home: &Path, home: &Path, value: &str) -> PathBuf {
    if value == "~" {
        return user_home.to_path_buf();
    }
    if let Some(rest) = value.strip_prefix("~/") {
        return user_home.join(rest);
    }
    // `join` keeps an absolute `value` as it is.
    home.join(value)
}

/// The URL must be a bare http(s) origin.
fn valid_remote(text: &str, source: &str) -> Result<Url, TargetError> {
    let bare = |u: &Url| {
        matches!(u.scheme(), "http" | "https")
            && u.username().is_empty()
            && u.password().is_none()
            && u.path() == "/"
            && u.query().is_none_or(str::is_empty)
            && u.fragment().is_none_or(str::is_empty)
    };
    let origin = Url::parse(text)
        .ok()
        .filter(bare)
        .and_then(|u| Url::parse(&u.origin().ascii_serialization()).ok());
    origin.ok_or_else(|| {
        TargetError(format!(
            "{source} must be an http(s) origin such as https://host.example.ts.net:7477"
        ))
    })
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;

    fn env_of(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
        let map: HashMap<String, String> = pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();
        move |name| map.get(name).cloned()
    }

    fn home_with_config(config: &str) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("config.toml"), config).unwrap();
        dir
    }

    fn resolve_in(home: &Path, extra: &[(&str, &str)]) -> Result<Target, TargetError> {
        let home = home.to_str().unwrap();
        let mut pairs = vec![("URUK_HOME", home), ("HOME", "/users/me")];
        pairs.extend_from_slice(extra);
        resolve(env_of(&pairs))
    }

    #[test]
    fn default_is_the_socket_under_uruk_home() {
        let dir = tempfile::tempdir().unwrap();
        let target = resolve_in(dir.path(), &[]).unwrap();
        assert_eq!(target, Target::Socket(dir.path().join("server.sock")));
    }

    #[test]
    fn uruk_home_defaults_to_dot_uruk() {
        let target = resolve(env_of(&[("HOME", "/nonexistent-home")])).unwrap();
        assert_eq!(
            target,
            Target::Socket(PathBuf::from("/nonexistent-home/.uruk/server.sock"))
        );
    }

    #[test]
    fn relative_uruk_home_resolves_against_the_current_directory() {
        let target = resolve(env_of(&[("URUK_HOME", "rel/home"), ("HOME", "/users/me")])).unwrap();
        let cwd = std::env::current_dir().unwrap();
        assert_eq!(target, Target::Socket(cwd.join("rel/home/server.sock")));
    }

    #[test]
    fn empty_socket_path_is_a_config_error() {
        let dir = home_with_config("socket_path = \"\"\n");
        let err = resolve_in(dir.path(), &[]).unwrap_err();
        let path = dir.path().join("config.toml");
        assert_eq!(
            err.0,
            format!(
                "invalid config {}: socket_path must not be empty",
                path.display()
            )
        );
    }

    #[test]
    fn socket_path_in_config_is_honored() {
        let dir = home_with_config("socket_path = \"s/uruk.sock\"\nhttp_port = 7477\n");
        let target = resolve_in(dir.path(), &[]).unwrap();
        assert_eq!(target, Target::Socket(dir.path().join("s/uruk.sock")));
        let dir = home_with_config("socket_path = \"~/x.sock\"\n");
        let target = resolve_in(dir.path(), &[]).unwrap();
        assert_eq!(target, Target::Socket(PathBuf::from("/users/me/x.sock")));
    }

    #[test]
    fn config_remote_url_is_used() {
        let dir = home_with_config("[remote]\nurl = \"https://box.example.ts.net:7477/\"\n");
        let target = resolve_in(dir.path(), &[]).unwrap();
        assert_eq!(target.label(), "https://box.example.ts.net:7477");
        assert!(matches!(target, Target::Url(_)));
    }

    #[test]
    fn uruk_url_wins_over_config() {
        let dir = home_with_config("[remote]\nurl = \"https://config.example\"\n");
        let target = resolve_in(dir.path(), &[("URUK_URL", "http://env.example:80")]).unwrap();
        assert_eq!(target.label(), "http://env.example");
    }

    #[test]
    fn empty_uruk_url_is_unset() {
        let dir = tempfile::tempdir().unwrap();
        let target = resolve_in(dir.path(), &[("URUK_URL", "")]).unwrap();
        assert!(matches!(target, Target::Socket(_)));
    }

    #[test]
    fn invalid_urls_are_rejected_with_the_cli_message() {
        let dir = tempfile::tempdir().unwrap();
        for bad in [
            "not a url",
            "ftp://host",
            "https://user:pw@host",
            "https://host/api",
            "https://host?q=1",
            "https://host#frag",
        ] {
            let err = resolve_in(dir.path(), &[("URUK_URL", bad)]).unwrap_err();
            assert_eq!(
                err.0,
                "URUK_URL must be an http(s) origin such as https://host.example.ts.net:7477",
                "{bad}"
            );
        }
    }

    #[test]
    fn invalid_config_url_names_the_file() {
        let dir = home_with_config("[remote]\nurl = \"https://host/path\"\n");
        let err = resolve_in(dir.path(), &[]).unwrap_err();
        let path = dir.path().join("config.toml");
        assert_eq!(
            err.0,
            format!(
                "[remote] url in {} must be an http(s) origin such as https://host.example.ts.net:7477",
                path.display()
            )
        );
    }

    #[test]
    fn remote_token_is_rejected() {
        let dir = home_with_config("[remote]\nurl = \"https://h\"\ntoken = \"x\"\n");
        let err = resolve_in(dir.path(), &[]).unwrap_err();
        assert!(
            err.0
                .ends_with("[remote] token: authentication was removed from uruk; delete `token`")
        );
    }

    #[test]
    fn malformed_config_is_an_error_even_with_uruk_url() {
        for config in ["not = [valid", "unknown_key = 1\n"] {
            let dir = home_with_config(config);
            let err = resolve_in(dir.path(), &[("URUK_URL", "http://h")]).unwrap_err();
            assert!(err.0.starts_with("invalid config "), "{}", err.0);
        }
    }
}
