# CLI contract

The standalone binary exposes local content and work state. Integrations use
argument arrays, not shell-interpolated commands, and request `--json` for
machine-readable results. Success exits with code 0. Invalid arguments, state
conflicts and operational errors currently exit with code 2 and a diagnostic on
stderr; no JSON error envelope is guaranteed. Reload the current snapshot before
retrying a revision conflict.

Commands use Cobra. Run `ramblings --help` or `ramblings <group> <command>
--help` for arguments and flags, or `ramblings completion` for shell completion.

## Assets

| Command | JSON result |
|---|---|
| `paths` | config, state and cache roots |
| `role list`, `skill list` | array of asset metadata |
| `role show ID`, `skill show ID` | asset metadata and complete Markdown content |
| `role path ID`, `skill path ID` | ID, bundle directory (`path`), absolute entry file (`entry`) |

Asset metadata uses `id`, `kind`, `description` (when present), `source` and
`entry` (bundle-relative). Pass `--project DIR --trust-project` to include
trusted project assets. Without trust, only user and built-in assets participate.
The cache is derived data; the original assets remain authoritative.

## Work state

Use `--project DIR` or `--project-id ID` to select the project. If neither is
provided, resolution starts from the working directory. Every item operation
takes a work ID; no implicit current item exists.

| Command | Arguments after command |
|---|---|
| `project resolve` | optional `--project DIR` |
| `work create` | title |
| `work list` | none |
| `work show` | work ID |
| `work bind` | work ID, worktree directory |
| `work complete`, `work archive`, `work export` | work ID |
| `mission propose` | work ID, objective JSON |
| `mission confirm`, `mission show` | work ID |
| `checklist add`, `checklist update` | work ID, task JSON |
| `checklist remove` | work ID, task ID |
| `checklist list` | work ID |
| `acceptance record` | work ID, criterion ID, evidence |
| `acceptance clear` | work ID, criterion ID |
| `acceptance request-manual` | work ID, criterion ID, check JSON (`reason`, `steps`, `expected`, `prior_evidence`) |
| `acceptance submit-manual` | work ID, criterion ID, `passed` or `failed`, user observation |
| `acceptance show` | work ID |
| `artifact show` | work ID, `brief` or `plan` |
| `artifact write` | work ID, `brief` or `plan`, Markdown text |

Structured mutations other than creation require `--revision N` from the
current snapshot and return the updated snapshot. List returns an array of
snapshots; show returns a snapshot or selected section. Export returns an
object with `work` and optional `brief`/`plan` strings. Artifact show and write
return a JSON string. Artifact writes are separately locked and do not change
the structured revision. Use `--` before positional text that resembles flags.

Example objective:

```json
{"objective":"Deliver feature","constraints":["Preserve existing API"],"acceptance":[{"id":"A1","text":"Tests pass"}]}
```

Example task (updates replace the entire task):

```json
{"id":"T1","title":"Implement","status":"completed","evidence":"go test passed","acceptance":["A1"]}
```

See [storage semantics](storage.md) for lifecycle and consistency guarantees.
