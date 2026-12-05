# Ramblings

Ramblings adds role presets and a work tracking panel to Paseo. Configure
role cards using shared Ramblings content, choose a provider and model, and
select the role when starting an agent. The work panel displays the current
mission, acceptance criteria and checklist from the standalone Ramblings tool.

Requires Paseo 0.19.1 or later and the Ramblings binary available on the daemon
host. The initial verified environment is Linux. Role instructions are applied
to explicitly selected sessions through Paseo's system prompt mechanism.
Providers without that capability are unsupported.

Team settings are stored in the user's Ramblings configuration directory.
Work records remain in the standalone tool's local state directory. Role
instructions and work references are sent to the selected model provider.
Existing Paseo and harness permissions remain in effect.
