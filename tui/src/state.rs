//! Per-launch-directory state: the Tickets list's project scope, view and
//! working query, kept in `$URUK_HOME/urukui-state.json` (local even in
//! remote mode) and restored on the next launch from the same directory.
//!
//! Writes re-read the file and merge, so TUIs in other directories keep
//! their entries, and go through a temp file and a rename, so the file is
//! never half-written. A corrupt file is copied to `.bak` before the first
//! write replaces it.

use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use urukui::api::View;

use crate::model::ProjectChoice;

/// The file's name under `$URUK_HOME`.
const FILE_NAME: &str = "urukui-state.json";
const VERSION: u32 = 1;

/// One directory's saved list state.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DirState {
    /// The project scope; `None` (null) means all projects.
    pub project: Option<String>,
    /// The active view's id.
    pub view: Option<String>,
    /// The working query, as last run successfully.
    pub query: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct StateFile {
    version: u32,
    dirs: BTreeMap<String, DirState>,
}

/// Where this launch's entry lives: the file and the launch directory.
#[derive(Debug, Clone)]
pub struct StateStore {
    pub path: PathBuf,
    pub dir: String,
}

impl StateStore {
    /// The store for `$URUK_HOME` and the canonical current directory.
    pub fn from_env() -> Result<Self, String> {
        let home = urukui::remote::uruk_home_from_env().map_err(|e| e.to_string())?;
        let path = home.join(FILE_NAME);
        let dir = std::env::current_dir()
            .and_then(|d| d.canonicalize())
            .map_err(|e| format!("state file {}: working directory: {e}", path.display()))?;
        Ok(Self {
            path,
            dir: dir.to_string_lossy().into_owned(),
        })
    }

    /// This directory's entry; a missing file or entry is `None`.
    pub fn load(&self) -> Result<Option<DirState>, String> {
        Ok(read(&self.path)
            .map_err(|e| self.error(&e))?
            .and_then(|mut file| file.dirs.remove(&self.dir)))
    }

    /// Merge `entry` into the file as it is now and replace it atomically,
    /// holding an exclusive lock on the sibling `.lock` file throughout so
    /// concurrent saves (other directories' TUIs) never lose an entry.
    pub fn save(&self, entry: &DirState) -> Result<(), String> {
        let io = |e: std::io::Error| self.error(&ReadError::Io(e));
        let _lock = lock(&self.path).map_err(io)?;
        let mut file = match read(&self.path) {
            Ok(file) => file.unwrap_or_default(),
            Err(ReadError::Io(e)) => return Err(self.error(&ReadError::Io(e))),
            Err(ReadError::Corrupt(_)) => {
                let bak = self.path.with_extension("json.bak");
                std::fs::copy(&self.path, &bak).map_err(|e| self.error(&ReadError::Io(e)))?;
                StateFile::default()
            }
        };
        file.version = VERSION;
        file.dirs.insert(self.dir.clone(), entry.clone());
        remove_leftovers(&self.path).map_err(io)?;
        write_atomic(&self.path, &file).map_err(io)
    }

    fn error(&self, e: &ReadError) -> String {
        format!("state file {}: {e}", self.path.display())
    }
}

enum ReadError {
    Io(std::io::Error),
    Corrupt(String),
}

impl std::fmt::Display for ReadError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ReadError::Io(e) => write!(f, "{e}"),
            ReadError::Corrupt(e) => f.write_str(e),
        }
    }
}

fn read(path: &Path) -> Result<Option<StateFile>, ReadError> {
    let text = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(ReadError::Io(e)),
    };
    let file: StateFile =
        serde_json::from_str(&text).map_err(|e| ReadError::Corrupt(e.to_string()))?;
    if file.version != VERSION {
        let message = format!("unsupported version {}", file.version);
        return Err(ReadError::Corrupt(message));
    }
    Ok(Some(file))
}

/// Lock the sibling `<file>.lock` exclusively; released when the handle drops.
fn lock(path: &Path) -> std::io::Result<std::fs::File> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(false);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let file = options.open(path.with_extension("json.lock"))?;
    file.lock()?;
    Ok(file)
}

/// Temp files from writers that died mid-write; with the lock held no
/// writer can be using one.
fn remove_leftovers(path: &Path) -> std::io::Result<()> {
    let (Some(parent), Some(name)) = (path.parent(), path.file_name()) else {
        return Ok(());
    };
    let prefix = format!("{}.tmp-", name.to_string_lossy());
    for dirent in std::fs::read_dir(parent)? {
        let dirent = dirent?;
        if dirent.file_name().to_string_lossy().starts_with(&prefix) {
            std::fs::remove_file(dirent.path())?;
        }
    }
    Ok(())
}

fn write_atomic(path: &Path, file: &StateFile) -> std::io::Result<()> {
    let tmp = path.with_extension(format!("json.tmp-{}", std::process::id()));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut out = options.open(&tmp)?;
    let json = serde_json::to_vec_pretty(file).map_err(std::io::Error::other)?;
    out.write_all(&json)?;
    out.sync_all()?;
    std::fs::rename(&tmp, path)
}

/// What the list starts on: a saved entry checked against what exists now,
/// else the cwd project and the first view.
#[derive(Debug, Clone, PartialEq)]
pub struct Restored {
    pub scope: Option<String>,
    pub view: Option<View>,
    pub query: String,
    /// The view's query, run if the server rejects `query`.
    pub fallback: Option<String>,
}

impl Restored {
    /// The entry this start corresponds to.
    pub fn dir_state(&self) -> DirState {
        DirState {
            project: self.scope.clone(),
            view: self.view.as_ref().map(|v| v.id.clone()),
            query: self.query.clone(),
        }
    }
}

/// Restore `entry` (views sorted by rank). A saved project that is gone or
/// archived falls back to the cwd project, else all; when the projects could
/// not be listed it is kept. A gone view falls back to the first view.
pub fn restore(
    entry: Option<&DirState>,
    views: &[View],
    projects: Option<&[ProjectChoice]>,
    cwd_project: Option<&str>,
) -> Restored {
    let cwd_project = cwd_project.map(str::to_string);
    let Some(entry) = entry else {
        let view = views.first().cloned();
        let query = view.as_ref().map(|v| v.query.clone()).unwrap_or_default();
        return Restored {
            scope: cwd_project,
            view,
            query,
            fallback: None,
        };
    };
    let exists = |key: &str| projects.is_none_or(|ps| ps.iter().any(|p| p.key == key));
    let scope = match &entry.project {
        Some(key) if exists(key) => Some(key.clone()),
        Some(_) => cwd_project,
        None => None,
    };
    let view = views
        .iter()
        .find(|v| Some(&v.id) == entry.view.as_ref())
        .or(views.first())
        .cloned();
    let fallback = view
        .as_ref()
        .map(|v| v.query.clone())
        .filter(|q| *q != entry.query);
    Restored {
        scope,
        view,
        query: entry.query.clone(),
        fallback,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::view;

    fn store(dir: &Path, launch: &str) -> StateStore {
        StateStore {
            path: dir.join(FILE_NAME),
            dir: launch.into(),
        }
    }

    fn entry(project: Option<&str>, view: &str, query: &str) -> DirState {
        DirState {
            project: project.map(str::to_string),
            view: Some(view.into()),
            query: query.into(),
        }
    }

    #[test]
    fn a_missing_file_is_no_entry() {
        let tmp = tempfile::tempdir().unwrap();
        assert_eq!(store(tmp.path(), "/a").load(), Ok(None));
    }

    #[test]
    fn saves_merge_with_other_directories_and_round_trip() {
        let tmp = tempfile::tempdir().unwrap();
        let (a, b) = (store(tmp.path(), "/a"), store(tmp.path(), "/b"));
        a.save(&entry(Some("uruk"), "v1", "is:open")).unwrap();
        b.save(&entry(None, "v2", "")).unwrap();
        a.save(&entry(Some("web"), "v1", "is:open")).unwrap();
        assert_eq!(a.load(), Ok(Some(entry(Some("web"), "v1", "is:open"))));
        assert_eq!(b.load(), Ok(Some(entry(None, "v2", ""))));
        let text = std::fs::read_to_string(&a.path).unwrap();
        let json: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(json["version"], 1);
        assert_eq!(json["dirs"]["/b"]["project"], serde_json::Value::Null);
        let mut names: Vec<_> = std::fs::read_dir(tmp.path())
            .unwrap()
            .map(|d| d.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        assert_eq!(names, ["urukui-state.json", "urukui-state.json.lock"]);
    }

    #[test]
    fn concurrent_saves_from_other_directories_all_survive() {
        fn save_many(dir: &Path, t: usize) {
            for i in 0..40 {
                let s = store(dir, &format!("/t{t}/{i}"));
                s.save(&entry(None, "v1", &format!("q{t}-{i}"))).unwrap();
            }
        }
        let tmp = tempfile::tempdir().unwrap();
        let threads: Vec<_> = (0..4)
            .map(|t| {
                let dir = tmp.path().to_path_buf();
                std::thread::spawn(move || save_many(&dir, t))
            })
            .collect();
        for t in threads {
            t.join().unwrap();
        }
        let text = std::fs::read_to_string(tmp.path().join(FILE_NAME)).unwrap();
        let file: StateFile = serde_json::from_str(&text).unwrap();
        assert_eq!(file.dirs.len(), 160, "every directory's entry kept");
    }

    #[test]
    fn a_save_removes_temp_files_left_by_dead_writers() {
        let tmp = tempfile::tempdir().unwrap();
        let stale = tmp.path().join("urukui-state.json.tmp-99999");
        std::fs::write(&stale, "half").unwrap();
        let other = tmp.path().join("unrelated.tmp-1");
        std::fs::write(&other, "keep").unwrap();
        store(tmp.path(), "/a")
            .save(&entry(None, "v1", ""))
            .unwrap();
        assert!(!stale.exists());
        assert!(other.exists());
    }

    #[cfg(unix)]
    #[test]
    fn the_file_is_private() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::tempdir().unwrap();
        let s = store(tmp.path(), "/a");
        s.save(&entry(None, "v1", "")).unwrap();
        let mode = std::fs::metadata(&s.path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
    }

    #[test]
    fn a_corrupt_file_errors_on_load_and_is_backed_up_before_a_save() {
        let tmp = tempfile::tempdir().unwrap();
        let s = store(tmp.path(), "/a");
        std::fs::write(&s.path, "{not json").unwrap();
        let err = s.load().unwrap_err();
        assert!(
            err.starts_with(&format!("state file {}: ", s.path.display())),
            "{err}"
        );
        assert_eq!(std::fs::read_to_string(&s.path).unwrap(), "{not json");
        s.save(&entry(None, "v1", "")).unwrap();
        let bak = tmp.path().join("urukui-state.json.bak");
        assert_eq!(std::fs::read_to_string(bak).unwrap(), "{not json");
        assert_eq!(s.load(), Ok(Some(entry(None, "v1", ""))));
    }

    #[test]
    fn an_unknown_version_is_an_error() {
        let tmp = tempfile::tempdir().unwrap();
        let s = store(tmp.path(), "/a");
        std::fs::write(&s.path, r#"{"version":2,"dirs":{}}"#).unwrap();
        assert!(s.load().unwrap_err().ends_with("unsupported version 2"));
    }

    fn views() -> Vec<View> {
        vec![
            view("v1", "Open", "is:open", "a"),
            view("v2", "Ready", "is:ready", "b"),
        ]
    }

    fn projects() -> Vec<ProjectChoice> {
        ["uruk", "web"]
            .map(|k| ProjectChoice {
                key: k.into(),
                name: k.into(),
            })
            .to_vec()
    }

    #[test]
    fn without_an_entry_the_cwd_project_and_first_view() {
        let r = restore(None, &views(), Some(&projects()), Some("uruk"));
        assert_eq!(r.scope.as_deref(), Some("uruk"));
        assert_eq!(r.view.unwrap().id, "v1");
        assert_eq!((r.query.as_str(), r.fallback), ("is:open", None));
    }

    #[test]
    fn an_entry_restores_scope_view_and_query() {
        let saved = entry(Some("web"), "v2", "is:ready type:bug");
        let r = restore(Some(&saved), &views(), Some(&projects()), Some("uruk"));
        assert_eq!(r.scope.as_deref(), Some("web"));
        assert_eq!(r.view.as_ref().unwrap().id, "v2");
        assert_eq!(r.query, "is:ready type:bug");
        assert_eq!(r.fallback.as_deref(), Some("is:ready"));
        assert_eq!(r.dir_state(), saved);
        let all = entry(None, "v1", "is:open");
        let r = restore(Some(&all), &views(), Some(&projects()), Some("uruk"));
        assert_eq!((r.scope, r.fallback), (None, None));
    }

    #[test]
    fn a_gone_project_falls_back_to_the_cwd_project_else_all() {
        let saved = entry(Some("gone"), "v1", "is:open");
        let r = restore(Some(&saved), &views(), Some(&projects()), Some("uruk"));
        assert_eq!(r.scope.as_deref(), Some("uruk"));
        let r = restore(Some(&saved), &views(), Some(&projects()), None);
        assert_eq!(r.scope, None);
        let r = restore(Some(&saved), &views(), None, None);
        assert_eq!(r.scope.as_deref(), Some("gone"), "unknown projects: kept");
    }

    #[test]
    fn a_gone_view_falls_back_to_the_first_view() {
        let saved = entry(None, "gone", "is:open");
        let r = restore(Some(&saved), &views(), Some(&projects()), None);
        assert_eq!(r.view.unwrap().id, "v1");
        assert_eq!(r.query, "is:open");
    }
}
