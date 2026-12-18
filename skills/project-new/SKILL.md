---
name: project:new
description: Use when starting, creating, setting up, or bootstrapping a new project, or registering an existing directory as a uruk project with its own brain section, GitHub repo, or CLAUDE.md
---

# project:new

One-step project setup around `uruk project init`. It is idempotent: re-running it on a half-set-up project only does the missing steps.

## 1. Gather (ask only what you can't infer)

| Decision | How to decide |
|---|---|
| **Root** | The directory the user names, else the cwd. ydn projects live under `~/ydn/<name>`, never `~/projects`. |
| **Key** | Short, lowercase letters/digits with inner dashes (`^[a-z](?:[a-z0-9-]*[a-z0-9])?$`); it prefixes every ticket ID. Propose one from the directory name. `uruk project list` shows taken keys; re-using one re-points that project's root, so confirm first. |
| **Name** | Display name (`--name`), only for a new project. |
| **Brain** | `main` (at `~/.uruk/brain`), for every project (ydn projects under `~/ydn` included); `uruk project init` picks it by default. Pass `--brain <name>` only when the user names another brain, and confirm it. |
| **GitHub** | Ask whether to create a **private** GitHub repo (`--github`). Skipped automatically if `origin` exists. |
| **What it is** | Ask for a sentence or two: purpose, stack, goals. Used in step 3. |

## 2. Run init

Run from the root, so mise selects the right gh identity (ydn credentials under `~/ydn`):

```bash
cd <root>
uruk project init <key> [--name "<Name>"] [--brain <name>] [--github]
```

It reports each step as `done`, `already done`, `skipped`, or `failed`: git repo, github repo, project, brain, sparse set, brain section (`projects/<key>/` with `CLAUDE.md`, `reference/`, `working/`), brain index, brain commit, brain push.

| Report | Do |
|---|---|
| `brain: skipped (no brain for this root; pass --brain)` | Ask which brain; re-run with `--brain <name>`. Registering a new brain (`uruk brain add`/`clone`) is the user's call. |
| `brain push: failed` | Retry with `uruk brain sync <brain>`; on a conflict, report the files and stop. |
| Error: brain `CLAUDE.md` has uncommitted changes | Tell the user; never commit or revert their edit. |
| `github repo: done` on a repo with no commits | gh created `origin` but pushed nothing (see step 3). |

## 3. Seed CLAUDE.md files

Write only what the user told you — no invented architecture, commands, or conventions.

1. **Brain section:** `uruk project show <key> --output json` → `data.brain_dir`. Replace the template line `Project knowledge for <key>.` in `<brain_dir>/CLAUDE.md` with the user's description; keep the `reference`/`working` links. Then, from the brain root (`uruk dream path --brain <brain>`): `git add <brain_section>/CLAUDE.md`, `git commit -m "brain: describe project <key>"`, and `uruk brain sync <brain>` if it has a remote.
2. **Repo:** if `<root>/CLAUDE.md` is missing, create it: `# <Name>`, the description, and a `## Development` section only for commands the user gave. If it exists, show proposed additions instead of overwriting. Commit only that file (`git add CLAUDE.md`, `git commit -m "Add CLAUDE.md"`). Push (`git push -u origin HEAD`) only if the user asks.

## 4. Report

The key, root, brain and section path, GitHub URL (if created), commits made, and anything left for the user.

## Red flags

- Writing the section into a brain other than `main` without the user naming it.
- `git init` in a brain section or creating a separate brain repo — sections live inside the brain repo.
- Running `uruk project init` with `--github` from outside the root (wrong gh identity).
- Overwriting an existing CLAUDE.md, or pushing without being asked.
