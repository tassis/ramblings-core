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
  workKey,
  supportedProviders,
  projectTeamKey,
  projectTeamsRpc,
  preparePrimaryProviderRpc,
} from "./shared/contract";
import { TeamPanel } from "./client/panel";

function RolePicker({ theme, host }: PluginComposerItemProps) {
  const composer = useComposer();
  const rpc = useRpc(teamRpc);
  const rpcProjects = useRpc(projectTeamsRpc);
  const rpcPreparePrimary = useRpc(preparePrimaryProviderRpc);
  const team = useQuery({
    queryKey: ["ramblings-team", host.id],
    queryFn: () => rpc({}),
  });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const selectedProject = composer.agent.metadata[projectTeamKey];
  const projectId =
    typeof selectedProject === "string" ? selectedProject : "user";
  const projects = useQuery({
    queryKey: ["ramblings-project-teams", host.id],
    queryFn: () => rpcProjects({}),
    enabled: composer.context !== "agent",
  });
  const current = composer.agent.metadata[roleKey];
  if (composer.context === "agent")
    return typeof current === "string" ? (
      <Text style={{ color: theme.colors.foregroundMuted }}>
        Ramblings: {current}
      </Text>
    ) : null;
  const nodes =
    (projectId === "user"
      ? team.data?.nodes
      : projects.data?.find((p) => p.id === projectId)?.nodes
    )?.filter((n) => n.role !== "conductor" && n.model && (supportedProviders.includes(n.provider) || (n.permissionPolicy && n.permissionPolicy !== "native"))) ?? [];
  return (
    <View>
      {!!projects.data?.length && (
        <Select
          title="Ramblings team"
          icon="Users"
          value={projectId}
          disabled={busy}
          options={[
            { value: "user", label: "User team" },
            ...projects.data.map((p) => ({
              value: p.id,
              label: p.name,
              description: p.id.slice(0, 8),
            })),
          ]}
          onValueChange={async ({ value }) => {
            setBusy(true);
            setError("");
            try {
              await composer.setMetadata({
                [roleKey]: null,
                [workKey]: null,
                [projectTeamKey]: value === "user" ? null : value,
              });
            } catch (e) {
              setError(String(e));
            } finally {
              setBusy(false);
            }
          }}
        />
      )}
      <Select
        title="Ramblings role"
        icon="Users"
        value={typeof current === "string" ? current : "none"}
        disabled={busy}
        options={[
          { value: "none", label: "None" },
          { value: "conductor", label: "Conductor", description: "Discussion and Mission drafting; OpenCode uses managed Plan mode" },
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
              await composer.setMetadata({ [roleKey]: null, [workKey]: null });
              return;
            }
            if (value === "conductor") {
              const provider = composer.agent.provider;
              if (provider === "opencode" || provider === "ramblings-opencode-worker" || provider === "ramblings-opencode-primary") {
                const model = composer.agent.model;
                const primary = await rpcPreparePrimary({ provider: "opencode" });
                if (provider !== primary) {
                  await composer.setProvider(primary);
                  if (model) await composer.setModel(model);
                }
                await composer.setMode("plan");
              } else if (!provider || (!supportedProviders.includes(provider) && !/^ramblings-(codex|omp|pi|claude)-primary$/.test(provider)))
                throw new Error("Choose a supported provider for Conductor first");
              await composer.setMetadata({
                [roleKey]: "conductor",
                [workKey]: null,
                [projectTeamKey]: projectId === "user" ? null : projectId,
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
              [projectTeamKey]: projectId === "user" ? null : projectId,
            });
          } catch (e) {
            setError(String(e));
          } finally {
            setBusy(false);
          }
        }}
      />
      {error ? (
        <Text style={{ color: theme.colors.foreground }}>{error}</Text>
      ) : null}
    </View>
  );
}
export default function contribute(client: PluginClientContext) {
  client.addWorkspacePanel({
    id: "team",
    title: "Ramblings",
    icon: "Users",
    locations: ["explorer", "workspace"],
    Component: TeamPanel,
  });
  client.addAgentPanel({
    id: "work",
    title: "Ramblings Work",
    icon: "ListChecks",
    locations: ["explorer", "workspace"],
    Component: TeamPanel,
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
