# Dream config

Fixture brain for parity tests against `ur dream`.

```toml
off_limits = ["reference/generated/**"]

[[folders]]
path = "reference"
role = "durable"

[[folders]]
path = "working"
role = "scratch"
promote_to = "reference"

[[folders]]
path = "notes"
role = "procedure"

[[ref_kinds]]
kind = "ticket"
id = "{key}"
patterns = ['\b(?P<key>EX-\d+)\b']
check = ["sh", "-c", "case \"$1\" in EX-1) echo 'status: closed';; EX-2) echo 'status: open';; EX-4) echo 'status: weird';; *) exit 3;; esac", "_", "{key}"]
state = '^status: (\w+)$'
done = ["closed"]
not_done = ["open", "in_progress"]

[[ref_kinds]]
kind = "pr"
id = "{repo}#{n}"
check = ["sh", "-c", "echo MERGED"]
done = ["MERGED"]
not_done = ["OPEN"]

[[ref_kinds.patterns]]
regex = '\bexample-org/(?P<repo>[\w-]+)#(?P<n>\d+)'

[[ref_kinds.patterns]]
regex = '\bPR #(?P<n>\d+)'
set = { repo = "example-repo" }

[[ref_kinds]]
kind = "branch"
patterns = ['\bexample-repo:feature/[\w-]+']

[unclassified]
pattern = '\b[A-Z][A-Z0-9]{1,9}-\d+\b'
ignore = ["ISO"]

[discovery]
allowed = true
max_calls = 20

[[repos]]
name = "example-repo"
path = "../example-repo"

[harvest]
transcripts = [".dream/fixture-harvest/t/*"]
memory = [".dream/fixture-harvest/mem"]
max_sessions = 1
max_message_chars = 40
```
