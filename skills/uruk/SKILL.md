---
name: uruk
description: Use when creating, listing, updating, closing, or searching tickets/tasks/bugs/TODOs, managing dependencies, planning features/roadmaps, saving ideas ("add this to ideas", "we might do X someday"), tracking work items, registering projects, managing or syncing brains, searching brain notes, or running/troubleshooting the uruk server — uses uruk
---

# uruk: Tickets, Features, Roadmaps, Ideas

Tickets live in **uruk**: `uruk ticket …` talks to the per-user `uruk-server` (launchd agent `dev.uruk.server`) over `~/.uruk/server.sock`. If a command exits 3 ("uruk-server not running"), the server is down — see [Server](#server).

- **Project from cwd:** commands default to the project whose registered root contains the current directory (and its repo). Outside a registered root, pass `-p <key>`. Register a root with `uruk project update <key> --root <dir>` (new project: `uruk project add <key> --root <dir>`).
- **IDs:** `<project>-<n>` (e.g. `ur-250`); features `<project>-F<n>` and roadmaps `<project>-R<n>`, or `F-<n>` / `R-<n>` when in no project; ideas likewise (`ur-I2`, `I-1`). IDs from old ur (`ur-f49c`) and IDs retired by moves/renames still resolve as aliases — always use whatever ID you were given; output shows the current one.
- **JSON:** `--output json` prints `{"data": …}` (e.g. `create` → `data.id`); errors go to stderr as `error[<code>]: msg`. Exit codes: 0 ok, 1 server error, 2 usage, 3 server unreachable.

## Creating Tickets

| Command | Purpose |
|---|---|
| `uruk ticket create "title"` | Create a task (type `task`, priority 2) |
| `uruk ticket create "title" --type design --priority 1` | Types: task, design, reminder. Priority 0=critical … 4=backlog |
| `uruk ticket create "title" --body "description"` | With description |
| `uruk ticket create "title" --parent <id>` | As child of a parent (epic) |
| `uruk ticket create "title" --repo <name> --feature ur-F3 --branch <b>` | Repo in the project, feature, branch |

## Querying Tickets

| Command | Purpose |
|---|---|
| `uruk ticket list` | Open top-level tickets in the cwd's project |
| `uruk ticket list --status open,in_progress` | Status filter (comma list): open, in_progress, in_review, to_verify, closed |
| `uruk ticket list --type design` | Type filter |
| `uruk ticket list -p <key>[,<key>]` | Specific project(s) |
| `uruk ticket list --all` | Every project |
| `uruk ticket list --children` | Include child tickets, not just top-level |
| `uruk ticket list --parent <id>` | Direct children of a ticket |
| `uruk ticket list --tree <id>` | A ticket and all its descendants (every status unless `--status`) |
| `uruk ticket list --feature ur-F3` | Tickets in a feature |
| `uruk ticket show <id>` | Full detail: body, meta, edges, activities, child counts, blocked |
| `uruk ticket ready <parent-id>` | Open, unblocked descendants by priority then rank — "what's next" |

### Query language (`-q`) and saved views (`--view`)

`uruk ticket list -q '<query>'` searches with the query language instead of the filter flags — every project unless the query has a `project:` term. Archived projects' tickets match only a scoped query: one with a non-negated `project:`, `parent:`, `under:` or `feature:` term naming something (`-project:x` and `parent:none` don't scope) (mixing `-q`/`--view` with `-p`, `--status`, `--type`, `--all`, `--children`, `--parent`, `--tree` or `--feature` is exit 2). Terms are whitespace-separated and ANDed; `key:a,b` ORs values; `-key:v` negates; bare words and `"phrases"` are full-text (prefix) search, and `-word` / `-"phrase"` exclude tickets matching them (a dash inside a word, `foo-bar`, is not negation; a lone `-` is an error).

| Key | Values |
|---|---|
| `project` | keys (no implicit cwd project in query mode) |
| `status` | open, in_progress, in_review, to_verify, closed, `all` (default open,in_progress,in_review) |
| `type`, `prio`/`priority` | `prio:<=1`, `prio:0,1`, `>N`, `<N`, `>=N` |
| `feature`, `parent`, `repo` | refs or `none` (`parent:none` = top-level) |
| `under` | all descendants of a ticket |
| `meta` | `key` or `key=value` |
| `is` | `blocked`, `ready`, `top` |
| `claimed` | `yes`, `no`: held by an agent session (stale claims count) |
| `holder` | the holding session's harness, host or name: `holder:agy`, `holder:desk-wsl`, `holder:claude@laptop#3` (host = the short host name, before the first `.`); `holder:none` = unheld |
| `worker` | the claim's subagent worker: `worker:none` = claimed, no worker; `worker:quiet` = worker quiet (10 min without a beat) or the claim's session stale; `worker:<name>` = that worker (`worker:w3`) |
| `created`, `updated` | `<14d`, `>2h`, `>=2026-01-01` |
| `sort` | priority (default), rank, updated, created, title; `-` = desc |

| Command | Purpose |
|---|---|
| `uruk ticket list -q 'project:ur is:ready prio:<=1'` | Query; output `{tickets,total}` in JSON |
| `uruk ticket list --view Ready` / `--view V-2` | A saved view's query; with `-q` the two are ANDed (the view keeps its status, default open,in_progress,in_review) and a `sort:` in `-q` overrides the view's sort |
| `uruk ticket list -q '…' --limit 50 --offset 50` | Paging (default 200, max 500); `(showing A-B of TOTAL)` on stderr when the page is not everything, `(showing 0 of TOTAL)` past the end |
| `uruk view list` / `show <name\|V-n>` | Saved views (the web UI's tabs), in tab order |
| `uruk view create --name N --query Q [--columns id,title,…] [-p key]` | `-p` prefixes `project:key` to the query (refused if the query already has a `project:` term); the query is checked before saving |
| `uruk view update <ref> [--name] [--query] [--columns]` / `delete <ref>` | Edit or remove |
| `uruk view rank <ref> --before <ref>` / `--after <ref>` | Reorder tabs |

A bad query is exit 1 `invalid_argument` with `(at S-E)` spans and `^` markers under the bad terms; an unknown view is exit 1 `not_found`.

## Updating Tickets

| Command | Purpose |
|---|---|
| `uruk ticket update <id> --status in_progress` | Start work; inside an agent session (Claude Code, Codex, agy with uruk hooks) it also claims the ticket for that session (a ticket a live session holds is a `conflict` naming the holder; `--force` takes it). `to_verify`, `closed` and moving back to `open` release the claim, `in_review` keeps it |
| `uruk ticket claim <id> [--force]` / `release <id>` | Claim or release without a status change (only inside an agent session; exit 2 otherwise; releasing an unheld ticket prints `<id> was not held`). `ticket show` prints `Held by: <name> (last seen Nm ago[, stale])`, plus `· worker w3 (Explore, active 2m ago)` or `· no worker` (see [Workers](#workers-subagents)) |
| `uruk agent ls [--all]` | Live agent sessions (`--all`: stale too) with what each holds |
| `uruk agent streams [-p key] [--mermaid]` | Work streams in flight: epics with claimed or in_progress/in_review/to_verify work, plus idle sessions; `--mermaid` prints each as a flowchart |
| `uruk agent send <to> "<text>"` | Mail a session (`claude@laptop#3`, see `agent ls`) or a ticket (`gs-12`: delivered to whoever holds it, or its next claimer; mail to a ticket you hold yourself comes back to you on your next beat). Sent from the calling session, else as a human. Ended sessions and closed tickets get no mail. Text starting with `-`: `uruk agent send <to> -- "<text>"` |
| `uruk agent inbox [--all]` | The calling session's unread mail (`--all`: read too); inside an agent session only. Hooks also inject up to 3 pending messages as `[uruk mail] from <name\|human> re <ticket>: …` on start and each beat, marking them read |
| `uruk ticket update <id> --status in_review` | PR up, waiting on CI or merge (you still own it; the claim stays) |
| `uruk ticket update <id> --status to_verify` | Work done, a human must check it (tests pass, PR merged or branch pushed, nothing left for the agent); releases your claim. Never close a to_verify ticket yourself: the human closes it or sends it back to `open` |
| `uruk ticket close <id>` / `open <id>` | Close / reopen (`close --force` with open children) |
| `uruk ticket update <id> --title … --body … --priority … --type …` | Edit fields |
| `uruk ticket update <id> --parent <id>` / `--unparent` | Re-parent / detach |
| `uruk ticket update <id> --branch <b>` / `--no-branch` | Branch |
| `uruk ticket update <id> --repo <name>` / `--feature <project>-Fn` | Repo / feature (`--no-repo`, `--no-feature` clear) |
| `uruk ticket move <id> <project> [--no-children]` | Move to another project (re-keys; old ID stays an alias) |
| `uruk ticket rank <id> --before <id>` / `--after <id>` | Order among siblings |
| `uruk ticket add-activity <id> "text" [--author <name>]` | Timestamped note |
| `uruk ticket list-activities <id> [--author <name>]` | Notes, oldest first |

### Workers (subagents)

A claim belongs to the session; a **worker** says which of the session's helpers (subagents) is on a ticket, so an orchestrator sees what each is doing, what nobody is on, and what went quiet. Claude Code's hooks start and end workers (`w1`, `w2`, … ) automatically and beat for them; for other harnesses or by hand use the CLI. All need a calling session (exit 2 outside one). Codex and agy sessions are registered by their own uruk hooks too (dotfiles), so these commands work there.

| Command | Effect |
|---|---|
| `uruk ticket claim <id> --worker <name\|agent-id>` | Claim (or re-claim) for that worker of your session; an unknown name or agent id is created on the spot. Re-claiming with another worker is a hand-off (noted on the ticket) |
| `uruk ticket claim <id> --no-worker` | Clear the ticket's worker |
| `uruk ticket update <id> --status in_progress --worker <w>` / `--no-worker` | Same, with the status change; `--worker` without `--status in_progress` is exit 2 |
| `uruk agent worker start <name> [--type <agent type>]` | Start (or revive) a hand-made worker; names are `[a-z0-9][a-z0-9-]{0,31}`, not `none` or `quiet` |
| `uruk agent worker beat <name>` / `end <name>` | `beat` marks it active (also marks your session alive, takes no mail) and, like `--worker`, creates an unknown name or agent id; a beat on an ended worker is ignored (use `start` to revive). `end` ends it (its claims stay yours, with no worker); ending an unknown one is `not_found` |
| `uruk agent worker ls [--quiet] [--all]` | Live workers of every session and what they hold (`--quiet`: unseen for 10 minutes; `--all`: ended too); the HOLDS column is text only (for JSON run `uruk ticket list -q claimed:yes`) |

When you hand a ticket to a subagent, claim it for the subagent: `uruk ticket claim <id> --worker <agentId>` (the Agent tool returns the id). A subagent told its worker name (the start hook injects it) claims with `--worker <name>`. Find unattended work with `uruk ticket list -q 'status:in_progress worker:none'` or `worker:quiet`. `uruk agent ls` lists each session's live workers; `agent streams` shows `<session>/<worker>` on claimed nodes.

Agent sessions are registered by harness hooks, not by hand: Claude Code, Codex and agy run `uruk agent hook <harness> <start|beat|end>` (wired up in dotfiles), which registers the session on start, heartbeats it on each prompt or tool round and ends it on exit. A session with no beat for 30 minutes goes stale (agy has no end hook, so its sessions go stale instead of ending); a stale holder's claim can be taken without `--force`. Outside a hooked session there is no session: claims and `agent inbox` exit 2.

## Dependencies, Links, Metadata

| Command | Purpose |
|---|---|
| `uruk ticket add-block <id> <blocker>` | `<blocker>` blocks `<id>` |
| `uruk ticket remove-block <id> <blocker>` | Remove blocking dependency |
| `uruk ticket add-link <id> <other>` / `remove-link` | Symmetric "relates to" link |
| `uruk ticket set-meta <id> <key> <value>` / `delete-meta <id> <key>` | Metadata |

## Queue

Queues are for automated work, not planning: a queue is a named, ordered list of tickets (any project, usually epics) an agent works through on its own. Add to one only when the user says "queue" or asks for agents to work through tickets. "Next on our list", "next up" or "do X before Y" is planning: order the roadmap instead ([Planning](#planning-features-and-roadmaps)), and don't suggest a queue for it. A queue exists while it has items; the default is `main`. `--queue <name|session>` on `add`, `remove`, `move`, `list` and `next` picks another (not on `queues` or `use`).

```
uruk queue add <ids...> [--first | --before <id> | --after <id>]   # default: the end; one already queued is a conflict
uruk queue remove|rm <ids...>                                       # one request per ID, in order; stops at the first failure (earlier IDs stay removed; stderr says `removed: ...`)
uruk queue move <id> (--first | --before <id> | --after <id>)      # exactly one
uruk queue list|ls [--all]                                          # POS ID STATUS READY BLOCKED WORKING VERIFY TITLE; --all adds closed
uruk queue next                                                     # read-only: nothing is claimed
uruk queue queues                                                   # names and item counts
uruk queue use <name> | --none                                      # bind (unbind) the calling session to a queue
```

Closed tickets are hidden from `list` and skipped by `next`, and return in place when reopened.

**Session queues:** `uruk queue use <name>` binds the calling agent session to a queue; every `uruk queue` command without `--queue` then uses it (else `main`), and the session start hook names it ("Your queue: ..."). `uruk agent ls` shows each session's QUEUE. `--queue` also takes a session name: "add this to <agent>'s queue" is `uruk queue add <id> --queue <session name>` (e.g. `claude@mini#350`). The bound session gets mail ("<ids> added to your queue <q> by <sender>"), shown by its next heartbeat or `uruk agent inbox`; an add by that session itself sends none. A recipient in a Rex pane whose turn ended 5+ minutes ago is woken (a prompt typed into its pane) by the sender's CLI, so new mail or queue work does not wait for the owner; a session waiting on a dialog is never woken; `wake_idle = false` under `[agents]` in config.toml turns it off.

**Orchestrator loop:** when the user says "add X to the queue", run `uruk queue add X`. After finishing a unit, run `uruk queue next`: it names the first item with ready work and lists all its ready tickets (work them, in parallel when independent), then "Skipped:" items with why (`to_verify`, blocked, in progress, or "all done, close it?"). Tell the user about skipped `to_verify` items, since a human has to check them. `next` never claims; claim tickets as usual.

## Planning: Features and Roadmaps

The roadmap is the plan, and its order says what comes next. To make something next, give it a feature in the roadmap if it has none, then `uruk feature rank` it before the first one that still has work to do (go by its tickets: a finished feature may still say `planned`), and say what it now comes before. This starts no work and touches no queue.

Features group tickets; roadmaps group features and nest. Each belongs to a project (`ur-F3`, `ur-R1`; numbered per project) or to none ("general": `F-93`, `R-14`), and can hold items from any project. Old IDs (`F-12` from before per-project numbering, or from a move) keep resolving everywhere, `feature:` queries and saved views included. JSON has `project` (null = general). Statuses: backlog, planned, in_progress, completed, canceled.

| Command | Purpose |
|---|---|
| `uruk feature create "title" [-p <key> \| --general] [--roadmap ur-R1] [--status planned]` | New feature. Project: the flag, else the roadmap's, else the cwd's, else general |
| `uruk feature list [-p <key> \| --general \| --all] [--roadmap ur-R1]` / `show ur-F3` | Features with ticket progress (default: the cwd's project, everything outside one; `--roadmap` alone lists that roadmap's features from every project) |
| `uruk feature update ur-F3 --status in_progress` / `--roadmap ur-R2` / `--no-roadmap` | Edit a feature |
| `uruk feature update ur-F3 -p <key>` / `--general` | Move it: a new ID there, the old one still works; its tickets stay put |
| `uruk roadmap create "title" [--parent ur-R1]` / `list [--parent ur-R1]` / `show` / `update` | Roadmaps; same project flags (moving one does not move its contents) |
| `uruk feature rank ur-F3 --before ur-F2` | Order features within a roadmap (`roadmap rank` likewise) |

## Ideas

An idea is something that might be done, not planned work: a title and notes, no priority or progress. "Add this to ideas", "we might do X someday" or "just an idea" means `uruk idea add`, never a ticket, feature or roadmap; those are for work that is planned. Promote an idea once the user decides to do it.

| Command | Purpose |
|---|---|
| `uruk idea add "title" [--body "notes"] [-p <key> \| --general]` | Save an idea (default: the cwd's project, else general). Use `--general` when it is about no project in particular |
| `uruk idea list [-p <key> \| --general \| --all]` | Open ideas, newest first; `--dropped`, `--promoted`, `--every-status` for others |
| `uruk idea show ur-I2` / `update ur-I2 [--title] [--body] [-p <key> \| --general]` | Show, edit, or move to another project (new ID, the old one still works) |
| `uruk idea promote ur-I2 --to feature [--roadmap ur-R1]` / `--to roadmap` | Create it as planned work in the same project; `idea show` and `feature show` / `roadmap show` link the two |
| `uruk idea drop ur-I2` / `restore ur-I2` | Set aside an open idea / reopen a dropped one |

## Projects

| Command | Purpose |
|---|---|
| `uruk project init <key> [--root <dir>] [--brain <name>] [--github] [--name <n>]` | One idempotent setup: git init, private GitHub repo (`--github`), registration, brain section. Root defaults to cwd; prefer the `project:new` skill |
| `uruk project show [key] --output json` | Project (default: cwd's) incl. `brain`, `brain_section` (default `projects/<key>`) and absolute `brain_dir` |
| `uruk project update <key> --brain <name> [--section <rel>]` / `--no-brain` | Set or clear the project's brain section |
| `uruk project archive <key>` / `unarchive <key>` | Hide a project from the web UI's pickers (or restore it); its tickets, IDs and queries keep working. `project list` shows every project with an ARCHIVED date; JSON has `archived_at`. Unscoped queries (`-q`, `--view`, the web views) skip archived projects' tickets; `project:`/`parent:`/`under:`/`feature:` terms, `-p <key>` and `--all` still include them |
| `uruk project delete <key> --confirm <key>` | Permanently delete an **archived** project with its tickets, edges, activities, meta, aliases and repo rows (children in other projects become top-level, its features, roadmaps and ideas become general with new IDs; the key is free again). Without a matching `--confirm` it prints the counts and exits 2. Brains, files and views are untouched |

## Brain

Brains are git repos of markdown (one, `main`, holds every project): top `CLAUDE.md`, one `DREAM.md`, `shared/`, and a `projects/<key>/` section per project. uruk registers them, maps projects to sections, and indexes them for search; content stays in git. Reading and writing knowledge is the `brain` skill; consolidation is `brain:dream` (it drives `uruk dream <sub> --brain <name>`; `uruk dream --help` lists subcommands).

| Command | Purpose |
|---|---|
| `uruk brain list` / `show <name>` | Registered brains: path, remote, `default_for` |
| `uruk brain search "<words>" [--brain <name>] [--project <key> \| --shared] [--limit <n>]` | Full-text search, best first (all words match; `word*` prefix) |
| `uruk brain add <name> [--path <dir>] [--remote <url>] [--default-for <dir>]` | Register an existing checkout (creates nothing; `--path` defaults to `~/.uruk/brain`, where the main brain lives); `update` / `remove` (never deletes files) |
| `uruk brain clone <name> --remote <url> [--path <dir>] [--sections shared,projects/<key>]` | Clone (sparse with `--sections`) and register; `--path` defaults to `~/.uruk/brain` (refused if another brain is there) |
| `uruk brain sections <name> [add\|remove <section>...]` | Show or change the sparse-checkout sections |
| `uruk brain sync [<name> \| --all]` | Commit every change, pull --rebase, push, reindex; stops on a conflict (resolve by hand). A background job does this every 15 minutes (`make -C ~/projects/uruk brain-sync`, log `~/.uruk/brain-sync.log`); it waits while notes are being edited or a dream run is open, and leaves a conflict for a manual sync |
| `uruk brain reindex [name]` | Rescan markdown into the search index |
| `uruk brain import-ur [--dry-run] [--map <key>=<brain>...]` | Import old ur brains into `projects/<key>` sections (sources only read) |
| `uruk dream path --brain <name>` / `--project <key>` | Brain root / a project's `brain_dir` |

## Server

`uruk-server` runs as a per-user launchd agent (`dev.uruk.server`) owning `~/.uruk/uruk.db`.

| Command | Purpose |
|---|---|
| `make -C ~/projects/uruk install` | Build and install a standalone copy (`~/.local/share/uruk`, with its own node) and put `uruk` on PATH (`~/.local/bin/uruk`); rerun to update |
| `make -C ~/projects/uruk service` | Install, then load the launchd agent running the installed copy |
| `make -C ~/projects/uruk service-status` | State, pid, last exit |
| `make -C ~/projects/uruk service-restart` | Restart (after `make install`, so it runs the new code) |
| `make -C ~/projects/uruk service-uninstall` | Unload and remove the agent |
| `uruk server` | Run the server in the foreground instead (Ctrl-C stops it) |
| `uruk web [--open]` | Web UI URL (needs `http_port` in `~/.uruk/config.toml`); `make -C ~/projects/uruk tailnet` also serves it on the tailnet |
| `urukui` | Terminal UI for tickets, features and roadmaps (finds the server like `uruk`; `~` in-app for keys; installed by `make install`) |

- **Log:** `~/.uruk/server.log`.
- **Remote:** `URUK_URL=https://<machine>.<tailnet>.ts.net:<port>` (or `[remote] url` in config.toml) points the CLI at another machine's server; commands that touch local files (`web`, `dream`, `brain clone/sections/sync/import-ur`, `project init`) refuse there. uruk has no authentication — no tokens or logins.
- **"no project for <dir>"** (exit 2): the cwd is outside every registered root — pass `-p <key>` or register it (`uruk project add <key> --root <dir>` / `uruk project update <key> --root <dir>`). `uruk project list` shows keys and roots.

## Guidelines

1. **"What should I work on next"** → `uruk ticket ready <epic>`. Skip entries that still have open children (`children_closed < children_total` in JSON) — those are sub-epics; their own children appear in the list.
2. **Add dependencies proactively** — if a ticket clearly depends on another, `add-block`.
3. **Use full IDs** (`ur-250`, not `250`).
4. **Check flags with `--help` or `--describe`** before guessing — uruk has no `--wip`, `approve`, `dispatchable` or `status` commands (those were ur's).

$ARGUMENTS
