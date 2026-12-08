# skills/

Agent skills for using uruk. They are hand-written (not compiled from specs) and are not installed from this repo directly: dotfiles links each one (`dotfiles/claude/skills/<name>` -> `../../../uruk/skills/<name>`) and its `claude/link-skills.sh` links that into `~/.claude/skills`, `~/.codex/skills` and `~/.gemini/config/skills`.

- One directory per skill, `skills/<name>/SKILL.md`; frontmatter has only `name` (matching the directory) and `description` (starting "Use when ...").
- When a CLI command or flag changes, update the skill in the same change, and check every command it names against `uruk <cmd> --help`.
- A new skill directory here also needs its link added in dotfiles.
