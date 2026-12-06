import { useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, Text, View } from "react-native";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAgent, useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import type { PluginTheme } from "@getpaseo/plugin";
import { missionReviewRpc, missionQueueRpc, missionConfirmRpc, missionControlRpc, missionHandoffRpc, missionExecutionsRpc, missionPreferenceRpc, workBindRpc, missionRunSchema, missionRunKey, roleKey, workKey, teamAvailabilityRpc } from "../shared/contract";
import type { MissionWork } from "../shared/mission-state";
import { MissionSection, ReviewSection } from "./missions-panel";

type Review = Awaited<ReturnType<ReturnType<typeof useRpc<typeof missionReviewRpc.input, typeof missionReviewRpc.output>>>>;

export function MissionReviewDetails({ work, review, theme }: { work: MissionWork; review?: Review; theme: PluginTheme }) {
  const text = { color: theme.colors.foreground };
  const muted = { color: theme.colors.foregroundMuted };
  const objective = work.mission?.proposal ?? work.mission?.confirmed?.at(-1);
  const previous = work.mission?.proposal ? work.mission.confirmed?.at(-1) : undefined;
  const changed = previous && objective ? ([
    ["Objective", previous.objective, objective.objective],
    ["Constraints", previous.constraints, objective.constraints],
    ["Non-goals", previous.non_goals, objective.non_goals],
    ["Decisions", previous.decisions, objective.decisions],
    ["Acceptance", previous.acceptance, objective.acceptance],
  ] as const).filter(([, before, after]) => JSON.stringify(before) !== JSON.stringify(after)).map(([label]) => label) : [];
  return <View style={{ gap: 16 }}>
    {objective ? <>
      {previous ? <Text style={muted}>Changed sections: {changed.join(", ") || "None"}</Text> : null}
      <Text style={{ ...text, fontWeight: "600" }}>Objective</Text>
      <Text selectable style={text}>{objective.objective}</Text>
      {previous && previous.objective !== objective.objective ? <MissionSection title="Previous objective" theme={theme}><Text selectable style={muted}>{previous.objective}</Text></MissionSection> : null}
      {([["Constraints", objective.constraints, previous?.constraints], ["Non-goals", objective.non_goals, previous?.non_goals], ["Decisions", objective.decisions, previous?.decisions]] as const).map(([label, values, before]) => <ReviewSection key={label} title={`${label}${changed.includes(label) ? " · Changed" : ""}`} theme={theme}>
        <View style={{ gap: 8 }}>
          {values?.length ? values.map((value, index) => <Text selectable key={index} style={text}>• {value}</Text>) : <Text style={muted}>None</Text>}
          {changed.includes(label) && before?.length ? <MissionSection title={`Previous ${label.toLowerCase()}`} theme={theme}>{before.map((value, index) => <Text selectable key={index} style={muted}>• {value}</Text>)}</MissionSection> : null}
        </View>
      </ReviewSection>)}
      <ReviewSection title={`Acceptance criteria${changed.includes("Acceptance") ? " · Changed" : ""}`} theme={theme}>
        {objective.acceptance.map(criterion => <Text selectable key={criterion.id} style={text}>{criterion.id} · {criterion.text}</Text>)}
        {previous && changed.includes("Acceptance") ? <MissionSection title="Previous acceptance criteria" theme={theme}>{previous.acceptance.map(criterion => <Text selectable key={criterion.id} style={muted}>{criterion.id} · {criterion.text}</Text>)}</MissionSection> : null}
      </ReviewSection>
    </> : null}
    <ReviewSection title="Plan" theme={theme}>
      {review ? <Text selectable style={text}>{review.plan ?? "No separate Plan document"}</Text> : <ActivityIndicator color={theme.colors.accent} />}
    </ReviewSection>
    {review ? <ReviewSection title="Execution checkout and team" theme={theme}>
      <Text selectable style={text}>{review.work.worktree ?? review.cwd}</Text>
      {review.team.filter(node => node.role !== "conductor").map(node => <View key={node.role} style={{ gap: 4 }}>
        <Text style={text}>{node.role} · {node.provider || "Not configured"} / {node.model || "Not configured"} · {node.modeId || "Default mode"} · {node.permissionPolicy || "Native policy"}</Text>
        {review.availability?.find(role => role.role === node.role && role.status !== "ready") ? <Text style={{ color: theme.colors.statusWarning }}>{review.availability.find(role => role.role === node.role)?.detail}</Text> : null}
        {node.skills?.length ? <Text style={muted}>Skills: {node.skills.join(", ")}</Text> : null}
        {node.prompt ? <Text selectable style={muted}>{node.prompt}</Text> : null}
      </View>)}
    </ReviewSection> : null}
  </View>;
}

export function MissionReviewScreen({ theme, host, params, navigation, layout }: PluginScreenProps) {
  const { agentId, workId, workspaceId } = params;
  const agent = useAgent(agentId ?? "");
  const rpcReview = useRpc(missionReviewRpc);
  const rpcQueue = useRpc(missionQueueRpc);
  const rpcConfirm = useRpc(missionConfirmRpc);
  const rpcBind = useRpc(workBindRpc);
  const rpcControl = useRpc(missionControlRpc);
  const rpcHandoff = useRpc(missionHandoffRpc);
  const rpcExecutions = useRpc(missionExecutionsRpc);
  const rpcPreference = useRpc(missionPreferenceRpc);
  const rpcAvailability = useRpc(teamAvailabilityRpc);
  const cache = useQueryClient();
  const [reviewed, setReviewed] = useState<Review | null>(null);
  const [error, setError] = useState("");
  const reviewQuery = useQuery({
    queryKey: ["ramblings-review-screen", host.id, agentId, workId],
    queryFn: async () => {
      const result = await rpcReview({ agentId, workId });
      setReviewed(result);
      return result;
    },
    enabled: !!agentId && !!workId && !reviewed,
    refetchOnWindowFocus: false, refetchOnReconnect: false,
  });
  const executions = useQuery({
    queryKey: ["ramblings-executions", host.id, reviewed?.cwd],
    queryFn: () => rpcExecutions({ cwd: reviewed!.cwd }),
    enabled: !!reviewed, refetchInterval: 1500,
  });
  const availability = useQuery({
    queryKey: ["ramblings-review-availability", host.id, reviewed?.work.worktree ?? reviewed?.cwd, reviewed?.team],
    queryFn: () => rpcAvailability({ cwd: reviewed!.work.worktree ?? reviewed!.cwd, nodes: reviewed!.team }),
    enabled: !!reviewed, refetchInterval: 10000,
  });
  const availabilityBlocked = !availability.data || !!availability.error || availability.isFetching || availability.data.some(role => role.status !== "ready");
  const preference = useQuery({
    queryKey: ["ramblings-mission-preference", host.id, reviewed?.cwd],
    queryFn: () => rpcPreference({ cwd: reviewed!.cwd }),
    enabled: !!reviewed,
  });
  const close = () => navigation?.openWorkspace({ workspaceId });
  const ownRun = missionRunSchema.safeParse(agent?.metadata[missionRunKey]).data;
  const matching = executions.data?.filter(entry => entry.run.workId === workId) ?? [];
  const busy = executions.data?.some(entry => entry.run.status === "running" || entry.run.cleanupPending || entry.agent.status === "running");
  const sameRunning = matching.some(entry => entry.run.status === "running" || entry.run.cleanupPending || entry.agent.status === "running");
  const role = agent?.metadata[roleKey];
  const idle = role === "conductor" ? agent?.status === "idle" : ["idle", "closed", "error"].includes(agent?.status ?? "");
  const action = useMutation({
    mutationFn: async (kind: "confirm" | "start" | "queue" | "queue-new") => {
      if (!reviewed) throw new Error("Review the Mission first");
      const { work, fingerprint } = reviewed;
      if (kind === "queue" || kind === "queue-new") {
        await rpcQueue({ agentId, action: { kind: "add", workId, fingerprint, freshSession: kind === "queue-new" } });
        return;
      }
      const separate = role === "conductor" || !!ownRun && (ownRun.workId !== workId || agent?.status === "closed" || agent?.status === "error") ||
        matching.length === 1 && matching[0].agent.id !== agentId;
      if (agent?.metadata[workKey] !== workId && (role === "conductor" || !separate))
        await rpcBind({ agentId, workId });
      if (kind === "confirm") {
        await rpcConfirm({ agentId, workId, revision: work.revision, fingerprint });
        setReviewed(await rpcReview({ agentId, workId }));
        return;
      }
      if (separate) await rpcHandoff({ agentId, workId, revision: work.revision, fingerprint });
      else await rpcControl({ agentId, action: "start", workId, revision: work.revision, runId: ownRun?.id, fingerprint });
    },
    onMutate: () => setError(""),
    onSuccess: (_, kind) => {
      void cache.invalidateQueries({ queryKey: ["ramblings-work", host.id] });
      void cache.invalidateQueries({ queryKey: ["ramblings-queue", host.id] });
      void cache.invalidateQueries({ queryKey: ["ramblings-executions", host.id] });
      if (kind !== "confirm") close();
    },
    onError: error => setError(String(error)),
  });
  const text = { color: theme.colors.foreground };
  const muted = { color: theme.colors.foregroundMuted };
  const button = (label: string, onPress: () => void, disabled = false) => <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress} style={{ padding: 12, opacity: disabled ? 0.45 : 1, borderRadius: 7, backgroundColor: theme.colors.surface2 }}><Text style={text}>{label}</Text></Pressable>;
  const proposal = reviewed?.work.mission?.proposal;
  const unavailable = !reviewed || action.isPending || !agent || !executions.data || !!executions.error;
  return <View style={{ flex: 1, padding: layout.compact ? 16 : 32, backgroundColor: theme.colors.surface0, gap: 16 }}>
    {reviewed ? <>
      <Text style={{ ...text, fontSize: 24, fontWeight: "600" }}>{reviewed.work.title}</Text>
      <Text style={muted}>Revision {reviewed.work.revision} · {proposal ? "Proposed changes" : "Confirmed"}</Text>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: 16, paddingBottom: 24 }}>
        <MissionReviewDetails work={reviewed.work} review={{ ...reviewed, availability: availability.data }} theme={theme} />
        {availabilityBlocked ? <Text style={{ color: theme.colors.statusWarning }}>{availability.data ? "Resolve unavailable harnesses or models first." : "Checking daemon harness and model catalog…"}</Text> : null}
        <Text style={muted}>Execution · {preference.data ? "Automatic continuation enabled" : "One turn at a time"}</Text>
        {proposal ? <Text style={muted}>Confirming replaces the current objective and clears previous acceptance evidence. Execution requires separate authorization.</Text> :
          <Text style={muted}>Add to Queue reuses a compatible team. Queue with New Team explicitly authorizes a new team when this Mission reaches the queue head.</Text>}
      </ScrollView>
      {error ? <Text style={{ color: theme.colors.statusDanger }}>{error}</Text> : null}
      {!proposal && reviewed.blocker ? <Text style={muted}>{reviewed.blocker}</Text> : null}
      {!proposal && busy ? <Text style={muted}>Another Mission is running or stopping. You can authorize a later start through the project queue.</Text> : null}
      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap", justifyContent: "flex-end" }}>
        {button("Cancel", close, action.isPending)}
        {proposal ? button("Confirm", () => action.mutate("confirm"), unavailable || !idle || sameRunning) : <>
          {button("Start now", () => action.mutate("start"), unavailable || availabilityBlocked || !idle || !!busy || !!reviewed.blocker || matching.length > 1)}
          {button("Add to Queue", () => action.mutate("queue"), unavailable || availabilityBlocked || !!reviewed.blocker || sameRunning)}
          {button("Queue with New Team", () => action.mutate("queue-new"), unavailable || availabilityBlocked || !!reviewed.blocker || sameRunning)}
        </>}
      </View>
    </> : <>
      {reviewQuery.error ? <Text style={{ color: theme.colors.statusDanger }}>{String(reviewQuery.error)}</Text> : <ActivityIndicator color={theme.colors.accent} />}
      {button("Cancel", close)}
    </>}
  </View>;
}
