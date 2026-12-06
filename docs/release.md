# Release preparation

The public release repository is `tassis/ramblings-core`. Version `0.1.0`
is prepared for tag `v0.1.0`; no tag, GitHub Release or Store submission is
created by local development. Publishing requires maintainer authorization.

## Maintainer checks

For each new release, update the Go development version in
`cmd/ramblings/main.go`, each integration package version and lockfile root
version, and `integrations/paseo/shared/release.ts` to the same version.
The build script rejects mismatched integration versions. The release build
injects the version via Go linker flags, without needing a source checkout
or Go runtime on the user's host.

```sh
bash scripts/build-release.sh v0.1.0 dist
bash scripts/test-install.sh dist v0.1.0
go test -race ./...
go vet ./...
```

The tag-triggered release workflow builds all six OS/architecture targets
and a deterministic integration ZIP, includes both installers and writes
`SHA256SUMS`. Native installer smoke tests on Linux, macOS and Windows
must succeed before the tag's release is published. Manual workflow runs
on a branch build/test artifacts without publishing. The smoke inputs
substitute only release transport; execution and checksum validation use
the actual release binary. Checksums protect against corrupt downloads;
download the manifest and assets from the trusted GitHub release.

| Platform | Evidence available during preparation |
|---|---|
| Linux amd64 | Native Core, Bash installer smoke, isolated Paseo UI |
| Linux arm64 / macOS amd64 and arm64 / Windows amd64 and arm64 | Cross-compiled; native CI smoke checks configured, not yet run |

Existing source workflows (`go install ./cmd/ramblings`, local host package
installation) remain available. Source Core reports the matching `-dev`
version, accepted by the Paseo compatibility check for local development.
Release installers require the exact release version.

## Paseo Store submission material

- Name: Ramblings
- Source: `https://github.com/tassis/ramblings-core/tree/v0.1.0/integrations/paseo`
  (after the tag and Core assets are published)
- Description: Configure native agent teams and track reviewed missions with
  the standalone Ramblings Core.
- Runtime ID: `ramblings-paseo`
- Categories: Orchestration (primary), Workspaces, Utils
- Requirements: Paseo daemon and client 0.19.1+, npm, matching Core on daemon
- Listing: `integrations/paseo/OVERVIEW.md`; manifest declares English sample
  team and Mission screenshots and PNG icon. Git preparation uses locked production dependencies.
- Submission: [official form](https://github.com/getpaseo/plugins/issues/new?template=submit-plugin.yml)
  after authorized release publication. Describe the Core prerequisite and
  trusted-code access.

Reference: [Paseo publishing rules](https://paseo.sh/docs/plugins/publishing).
The listing and assets are prepared for review; they do not imply registry
approval or publication. Before submitting, verify the actual public tag and
GitHub release assets from an isolated daemon using the matching Core. Do not
replace an existing local or registry installation with a different source
without reviewing its identity and settings.
