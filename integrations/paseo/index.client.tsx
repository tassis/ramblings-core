import { useState } from "react";
import { Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import {
  useComposer,
  useRpc,
  type PluginClientContext,
  type PluginComposerItemProps,
} from "@getpaseo/plugin/client";
import { Select } from "@getpaseo/plugin/client/ui";
import {
  teamRpc,
  roleKey,
  roleOptOutKey,
  isManagedPrimary,
  workKey,
  supportedProviders,
  projectTeamKey,
} from "./shared/contract";
import { TeamPanel } from "./client/panel";
import { MissionReviewScreen } from "./client/mission-review";
import { CoreSetupGate, useCoreStatus } from "./client/core-setup";

function RolePicker({ theme, host }: PluginComposerItemProps) {
  const composer = useComposer();
  const core = useCoreStatus(host.id);
  const rpc = useRpc(teamRpc);
  const team = useQuery({
    queryKey: ["ramblings-team", host.id],
    queryFn: () => rpc({}),
    enabled: core.data?.status === "ready" && !core.error,
  });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const explicit = composer.agent.metadata[roleKey];
  const managedPrimary = isManagedPrimary(composer.agent.provider);
  const optedOut = composer.agent.metadata[roleOptOutKey] === true;
  const current = explicit ?? (composer.context !== "agent" && managedPrimary && !optedOut ? "conductor" : undefined);
  if (core.data?.status !== "ready" || core.error)
    return <Text style={{ color: theme.colors.foregroundMuted }}>Ramblings: {core.isPending ? "checking Core…" : "Setup required · Open Ramblings"}</Text>;
  if (composer.context === "agent")
    return typeof current === "string" ? (
      <Text style={{ color: theme.colors.foregroundMuted }}>
        Ramblings: {current}
      </Text>
    ) : null;
  const nodes =
    team.data?.nodes.filter((n) => n.role !== "conductor" && n.model && (supportedProviders.includes(n.provider) || (n.permissionPolicy && n.permissionPolicy !== "native"))) ?? [];
  return (
    <View>
      <Select
        title="Ramblings role"
        icon="Users"
        value={typeof current === "string" ? current : "none"}
        disabled={busy}
        options={[
          { value: "none", label: "None" },
          { value: "conductor", label: "Conductor", description: "Discussion and Mission drafting; OpenCode starts in Plan, OMP in Always Ask" },
          ...nodes.map((n) => ({
            value: n.role,
            label: n.role,
            description: `${n.provider}/${n.model}`,
          })),
        ]}
        onValueChange={async ({ value }) => {
          setBusy(true);
          setError("");
          try {
            if (value === "none") {
              await composer.setMetadata({ [roleKey]: null, [roleOptOutKey]: managedPrimary ? true : null, [workKey]: null, [projectTeamKey]: null });
              return;
            }
            if (value === "conductor") {
              const provider = composer.agent.provider;
              const base = provider?.replace(/^ramblings-(opencode|omp|pi)-(worker|primary)$/, "$1");
              if (base === "pi") throw new Error("Pi Conductor is not yet supported: direct Ramblings tool exposure is unverified. Pi remains available for workers.");
              if (!provider || (!supportedProviders.includes(provider) && !isManagedPrimary(provider)))
                throw new Error("Choose a supported provider for Conductor first");
              await composer.setMetadata({
                [roleKey]: "conductor",
                [roleOptOutKey]: null,
                [workKey]: null,
                [projectTeamKey]: null,
              });
              return;
            }
            const node = nodes.find((n) => n.role === value);
            if (!node) return;
            await composer.setMetadata({ [roleKey]: null, [workKey]: null });
            if (composer.agent.provider !== node.provider)
              await composer.setProvider(node.provider);
            await composer.setModel(node.model);
            await composer.setMetadata({
              [roleKey]: node.role,
              [roleOptOutKey]: null,
              [projectTeamKey]: null,
            });
          } catch (e) {
            setError(String(e));
          } finally {
            setBusy(false);
          }
        }}
      />
      {managedPrimary && optedOut && !explicit ? (
        <Text style={{ color: theme.colors.foregroundMuted }}>Choose a native provider to start without a Ramblings role.</Text>
      ) : null}
      {error ? (
        <Text style={{ color: theme.colors.foreground }}>{error}</Text>
      ) : null}
    </View>
  );
}
export default function contribute(client: PluginClientContext) {
  const openReview = (params: { agentId: string; workId: string; workspaceId: string }) =>
    client.openScreen({ screenId: "mission-review", params });
  client.addScreen({ id: "mission-review", title: "Review Mission / Plan", Component: props =>
    <CoreSetupGate hostId={props.host.id} theme={props.theme}><MissionReviewScreen {...props} /></CoreSetupGate> });
  client.addWorkspacePanel({
    id: "team",
    title: "Ramblings",
    icon: "Users",
    locations: ["explorer", "workspace"],
    Component: props => <CoreSetupGate hostId={props.host.id} theme={props.theme}><TeamPanel {...props} openReview={openReview} /></CoreSetupGate>,
  });
  client.addAgentPanel({
    id: "work",
    title: "Ramblings Work",
    icon: "ListChecks",
    locations: ["explorer", "workspace"],
    Component: props => <CoreSetupGate hostId={props.host.id} theme={props.theme}><TeamPanel {...props} openReview={openReview} /></CoreSetupGate>,
  });
  client.addCommandCenterItem({
    id: "open-team",
    title: "Open Ramblings",
    icon: "Users",
    context: "workspace",
    onSelect({ workspaceLayout }) {
      workspaceLayout.open({ panelId: "team" }, { placement: { type: "explorer" } });
      workspaceLayout.explorer.show();
    },
  });
  client.addCommandCenterItem({
    id: "open-work",
    title: "Open Ramblings Work for agent",
    icon: "ListChecks",
    context: "agent",
    onSelect({ workspaceLayout, agent }) {
      workspaceLayout.open({ panelId: "work", params: { agentId: agent.id } }, { placement: { type: "explorer" } });
      workspaceLayout.explorer.show();
    },
  });
  client.addComposerItem({ id: "role", Component: RolePicker });
  return () => {};
}
