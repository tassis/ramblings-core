# Ramblings

Ramblings provides a team configuration and mission workbench in Paseo.
Choose native providers, fixed model IDs and role-specific working methods,
review objectives and acceptance criteria, and follow the team's actual
native sessions as a mission progresses.

The plugin uses the standalone Ramblings Core to store work items and
record mission decisions. Paseo remains responsible for agent sessions,
permissions and execution. The team editor checks the selected daemon's
provider and model catalog before deployment and mission execution.

Requires Paseo daemon and client 0.19.1 or later, npm on the daemon host
for the locked graph-rendering dependency, and a compatible Ramblings Core
executable on that host. The matching Core version is shown in the Setup
panel; it provides a checksum-verifying command that the user can copy and
run manually. The plugin does not download or execute the installer.
Linux amd64 is the verified environment. macOS, Linux arm64 and Windows
release binaries are cross-compiled; native verification is tracked in
the [repository documentation](https://github.com/tassis/ramblings-core).
No separate Ramblings account or API token is required. Agent providers
may require their own accounts and credentials.

Named project presets and active project teams are stored in the selected
checkout's `.ramblings/presets/paseo/` directory for optional Git sharing.
User presets and work records remain in local Ramblings configuration and
state directories. Session identity, permissions and execution state stay
in Paseo or the native harness. The selected agent provider receives role
instructions, work references, user messages and tool results as needed
for its work. The plugin reads local project data and calls the configured
Core executable; it is trusted code running on the daemon host. It does
not provide independent filesystem isolation. Native Paseo and harness
permissions remain in effect. Unsupported providers or missing model
bindings block execution instead of being replaced automatically.
