# skills/

Agent skills for using uruk. They are hand-written (not compiled from specs) and are not installed from this repo directly: dotfiles links each one (`dotfiles/claude/skills/<name>` -> `../../../uruk/skills/<dir>`) and its `claude/link-skills.sh` links that into `~/.claude/skills`, `~/.codex/skills` and `~/.gemini/config/skills`.

- One directory per skill, `skills/<dir>/SKILL.md`; frontmatter has only `name` and `description` (starting "Use when ..."). `<dir>` is `name`, or a filesystem-safe form of it when `name` has characters like `:` (`project-new` for `project:new`); the dotfiles link carries the real `name`.
- When a CLI command or flag changes, update the skill in the same change, and check every command it names against `uruk <cmd> --help`.
- A new skill directory here also needs its link added in dotfiles.
