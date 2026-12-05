# Ramblings repository guidance

Read [architecture](docs/architecture.md) and [maintenance policy](docs/policy.md)
before changing this repository. Use [CLI](docs/cli.md) and
[storage](docs/storage.md) as the public contracts for implementation changes.

Keep the Go core independent of host integrations. Use Cobra for CLI commands,
put domain rules in `internal/work` and persistence in `internal/store`, and
keep host-specific functionality in `integrations/<host>`.

Use the smallest maintainable change and verify the requested outcome.
