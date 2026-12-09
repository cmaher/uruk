#!/bin/sh
# Copy fixture brain $1 into $2 and make it a git repository with fixed history:
# a `brain: init` commit with everything, then a dated dream-run commit touching working/alpha, an
# uncommitted stream, and an empty folder (git cannot hold one).
set -eu
src=$1
dest=$2
cp -R "$src/." "$dest/"
cd "$dest"
commit() {
	GIT_AUTHOR_DATE="$1" GIT_COMMITTER_DATE="$1" git -c user.name=fixture \
		-c user.email=fixture@example.com -c commit.gpgsign=false commit -q -m "$2"
}
git init -q
git add -A
commit "2026-01-01T12:00:00Z" "brain: init"
printf '\nMore alpha work.\n' >>working/alpha/design.md
git add -A
commit "2026-01-15T12:00:00Z" "brain:dream: 2026-01-15"
mkdir -p working/delta
printf 'Delta, uncommitted: EX-2.\n' >working/delta/notes.md
mkdir -p reference/empty
# Harvest inputs: idle since fixed instants (cp gave them the current time).
h=.dream/fixture-harvest
touch -d 2026-01-09T12:00:00Z "$h/t/a/s1.jsonl"
touch -d 2026-01-10T08:30:00Z "$h/t/b/s2.jsonl"
touch -d 2026-01-10T09:00:00Z "$h/t/b/s3.jsonl"
touch -d 2026-01-11T00:00:00Z "$h/mem/fact.md"
