# Development and maintenance policy

## 1. Keep ownership explicit

- Place code in the package that owns its responsibility, following
  [architecture.md](architecture.md).
- Add new CLI commands with Cobra. Use its flag, argument, help and completion
  mechanisms instead of custom parsers. Keep handlers focused on translating
  inputs, calling domain/store functions and rendering outputs.
- Put Work Item invariants in `internal/work`; put filesystem and transaction
  mechanics in `internal/store`. Do not enforce an invariant only in a CLI or UI
  path when another caller could bypass it.
- Keep host-specific API imports, presets, model configuration, delegation
  instructions, activation and permissions inside their respective integration.
- Do not create generic `utils`, `common`, framework or adapter layers merely
  to organize unrelated code. Extract a shared abstraction when actual callers
  justify it.

## 2. Keep the core small

- Preserve a single native Go executable with embedded Roles and Skills.
- Prefer established libraries for nontrivial standard functionality when
  appropriate (Cobra for CLI, YAML library for frontmatter). The standard
  library is sufficient for straightforward functionality.
- Add dependencies for concrete needs; avoid implementing a parallel library
  or introducing a service for a local file operation.
- No agent registry, delegation runtime, workflow engine, database, event
  sourcing, inference resource management or global session registry without
  an explicit product decision.
- Avoid speculative extensibility. Use small packages with clear ownership and
  readable code; split files by responsibility when they become hard to follow.

## 3. Preserve data and interface contracts

- The state directory is external to the repository. Project `.ramblings/`
  is optional configuration, not a new work-record archive.
- One authoritative structured snapshot per Work Item; optional Brief and Plan
  documents are separate. No competing canonical state in integration plugins.
- Maintain explicit project and item identity, schema validation, revision
  checks, locking and atomic publication when modifying state.
- Preserve confirmed Mission history and keep acceptance evidence tied to the
  current objective. Checklist completion alone cannot establish Mission success.
- Do not silently discard records or migrate existing user data.
- Preserve documented CLI arguments, JSON field names and success/error
  behavior for existing integrations. Document intentional breaking changes,
  their versioning and migration requirements.

## 4. Keep integrations native and opt-in

- Installing a plugin must not activate Ramblings in ordinary sessions.
- Bind functionality to a user-selected role, mode or preset.
- Core assets remain harness-neutral. Do not embed fixed collaborator names,
  tool calls, model IDs or host permission configuration in Roles or Skills.
  Skills may refer to the common Ramblings CLI.
- Integrations supply actual collaboration context and use native delegation.
  Do not track harness-internal subagents.
- Use fixed, explicit model bindings. Unsupported host capabilities should be
  visible; do not silently switch models or introduce an alternate runtime.
- Distinguish prompt guidance, tool exposure and enforceable permissions.
  Avoid competing activation policies when integrations coexist.

## 5. Make changes proportional and verifiable

- Understand the request and existing behavior, state important assumptions,
  and clarify consequential uncertainty before implementation.
- Prefer the simplest solution that satisfies the agreed requirements. Avoid
  unrelated cleanup, speculative features and unnecessary abstraction.
- Define observable completion criteria. For data changes, verify persisted
  state and relevant failure paths, not just command success.
- Keep tests near the packages they exercise. Add regression coverage for
  behavior that existing tests cannot establish.
- Before completing a Go change, run `go test -race ./...`, `go vet ./...` and
  `git diff --check`. For CLI behavior, exercise the actual binary or command
  entry point with temporary state. For integration behavior, test the real host
  activation path and distinguish actual evidence from mock or API inspection.
- Do not claim untested platform support. Linux is the current baseline;
  native macOS and Windows verification is deferred.

## 6. Maintain the documentation

- Update architecture when package responsibilities or dependency boundaries
  change.
- Update CLI/storage contracts when public behavior changes.
- Keep integration-specific setup and limitations with that integration.
- Record substantive product decisions before implementing changes that alter
  the agreed architecture; routine implementation details need no new brief.
