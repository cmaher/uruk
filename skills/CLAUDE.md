# skills/

Agent skills for using uruk. They are hand-written (not compiled from specs) and are not installed from this repo directly: skillz (`~/projects/skillz`) lists this folder in `external_roots` of its machine config (`~/.config/skillz/config.toml`) and `uv run skillz.py install` links each `<dir>` into the agents' global skill folders under its frontmatter `name`.

- One directory per skill, `skills/<dir>/SKILL.md`; frontmatter has only `name` and `description` (starting "Use when ..."). `<dir>` is `name`, or a filesystem-safe form of it when `name` has characters like `:` (`project-new` for `project:new`); skillz links it under the frontmatter `name`, which must not clash with a skillz skill.
- When a CLI command or flag changes, update the skill in the same change, and check every command it names against `uruk <cmd> --help`.
- After adding, renaming or removing a skill here, run `uv run skillz.py install` in the skillz repo.
