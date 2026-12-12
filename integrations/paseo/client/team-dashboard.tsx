import { useEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Easing, PanResponder, Pressable, Text, View } from "react-native";
import { useAgent, useAgents, type AgentRef, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { ProviderIcon, Icon } from "@getpaseo/plugin/client/ui";
import type { PluginTheme } from "@getpaseo/plugin";
import { missionRunSchema, missionRunKey, roleKey, retiredExecutionKey } from "../shared/contract";
import { layoutTeam, reviewPairs, type GraphEdge } from "./team-graph-layout";
import { teamAgentStatus } from "./team-status";
import { useTeamWaiting } from "./use-team-waiting";

function AgentCard({ agentRef, theme, detailed, openAgent, pulse, waitingOn = 0 }: { agentRef: AgentRef; theme: PluginTheme; detailed: boolean; openAgent?: (id: string) => void; pulse: Animated.Value; waitingOn?: number }) {
  const agent = useAgent(agentRef);
  if (!agent) return null;
  const { colors } = theme;
  const role = agent.metadata[roleKey];
  const canOpen = role === "orchestrator" && !!openAgent && !agent.metadata[retiredExecutionKey];
  const run = missionRunSchema.safeParse(agent.metadata[missionRunKey]).data;
  const status = teamAgentStatus(agent, run?.status === "completed", waitingOn);
  const statusLabel = status === "Waiting" ? `Waiting (${waitingOn})` : status;
  const statusColor = status === "Permission needed" ? colors.statusWarning
    : status === "Error" ? colors.statusDanger
    : status === "Waiting" ? colors.accent
    : status === "Running" || status === "Completed" || status === "Ready to review" ? colors.statusSuccess : colors.foregroundMuted;
  return (
    <View style={{ flex: 1, position: "relative" }}>
    <Pressable accessibilityRole={canOpen ? "button" : undefined} accessibilityLabel={`${canOpen ? "Open " : ""}${agent.title ?? agent.id}, ${statusLabel}`}
      disabled={!canOpen} onPress={() => { if (canOpen) openAgent?.(agent.id); }}
      style={{ flex: 1, padding: 10, gap: 5, borderRadius: 9, borderWidth: 1, borderColor: colors.border,
        borderLeftWidth: 3, borderLeftColor: statusColor, backgroundColor: colors.surface0 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <ProviderIcon provider={agent.provider} size={16} color={colors.foreground} />
        <Text selectable={false} numberOfLines={1} style={{ flex: 1, fontSize: 10, fontWeight: "600", color: colors.foregroundMuted, textTransform: "uppercase" }}>{typeof role === "string" ? role : "Agent"}</Text>
        <View style={{ width: 14, height: 14, alignItems: "center", justifyContent: "center" }}>
          {status === "Running" ? <Animated.View pointerEvents="none" style={{ position: "absolute", width: 14, height: 14, borderRadius: 7, backgroundColor: statusColor,
            opacity: pulse.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0.5, 0.12, 0.5] }),
            transform: [{ scale: pulse.interpolate({ inputRange: [0, 0.5, 1], outputRange: [1.1, 1.65, 1.1] }) }] }} /> : null}
          <Animated.View style={{ width: status === "Running" ? 10 : 7, height: status === "Running" ? 10 : 7, borderRadius: 5, backgroundColor: statusColor,
            opacity: status === "Running" ? pulse.interpolate({ inputRange: [0, 0.5, 1], outputRange: [1, 0.65, 1] }) : 1 }} />
        </View>
      </View>
      <Text selectable={false} numberOfLines={1} style={{ color: colors.foreground, fontWeight: "600", fontSize: 13 }}>{agent.title ?? agent.id.slice(0, 8)}</Text>
      <Text selectable={false} numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 11 }}>{agent.model ?? agent.provider}</Text>
      <Text selectable={false} numberOfLines={1} style={{ color: statusColor, fontSize: 11 }}>{statusLabel}{detailed && agent.currentModeId ? ` · ${agent.currentModeId}` : ""}</Text>
    </Pressable>
    </View>
  );
}

export function TeamDashboard({ workspaceId, rootAgentId, linkedExecutionId, linkedWorkspaceId, host, theme, navigation, layout }: Pick<PluginWorkspacePanelProps, "workspaceId" | "host" | "theme" | "navigation" | "layout"> & { rootAgentId?: string; linkedExecutionId?: string; linkedWorkspaceId?: string }) {
  const workspaceWaiting = useTeamWaiting(host.id, workspaceId);
  const linkedWaiting = useTeamWaiting(host.id, linkedWorkspaceId === workspaceId ? undefined : linkedWorkspaceId);
  const [showClosed, setShowClosed] = useState(false);
  const [showDisplaySettings, setShowDisplaySettings] = useState(false);
  const [detailed, setDetailed] = useState(!layout.compact);
  const [zoom, setZoom] = useState<number | null>(null);
  const [canvasWidth, setCanvasWidth] = useState(0);
  const [canvasHeight, setCanvasHeight] = useState(0);
  const canvas = useRef<View>(null);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const panRef = useRef(pan);
  panRef.current = pan;
  const origin = useRef(pan);
  const drag = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, gesture) => Math.abs(gesture.dx) + Math.abs(gesture.dy) > 6,
    onPanResponderGrant: () => { origin.current = panRef.current; },
    onPanResponderMove: (_, gesture) => setPan({ x: origin.current.x + gesture.dx, y: origin.current.y + gesture.dy }),
  }), []);
  const groups = useAgents({ hosts: [host.id], where: agent => (agent.workspaceId === workspaceId || agent.workspaceId === linkedWorkspaceId) && !agent.background && !agent.metadata[retiredExecutionKey] && (showClosed || agent.status !== "closed"), orderBy: "createdAt", groupBy: agent => agent.parentAgentId ?? "" });
  const runningAgents = useAgents({ hosts: [host.id], where: agent => (agent.workspaceId === workspaceId || agent.workspaceId === linkedWorkspaceId) && !agent.background && !agent.metadata[retiredExecutionKey] && agent.status === "running" && agent.attentionReason !== "permission" });
  const roleGroups = useAgents({ hosts: [host.id], where: agent => (agent.workspaceId === workspaceId || agent.workspaceId === linkedWorkspaceId) && !agent.background && (showClosed || agent.status !== "closed") && typeof agent.metadata[roleKey] === "string", groupBy: agent => String(agent.metadata[roleKey]) });
  const allChildren = new Map(groups.map(group => [group.key, group.items]));
  const included = new Set<string>();
  const includeBranch = (id: string) => {
    if (included.has(id)) return;
    included.add(id);
    for (const child of allChildren.get(id) ?? []) includeBranch(child.id);
  };
  if (rootAgentId) includeBranch(rootAgentId);
  else for (const group of roleGroups) for (const ref of group.items) includeBranch(ref.id);
  if (linkedExecutionId) includeBranch(linkedExecutionId);
  for (const ref of roleGroups.find(group => group.key === "conductor")?.items ?? []) included.delete(ref.id);
  const agents = groups.flatMap(group => group.items).filter(ref => included.has(ref.id));
  const runningIds = new Set(runningAgents.map(ref => ref.id).filter(id => included.has(id)));
  const hasRunning = runningIds.size > 0;
  const pulse = useRef(new Animated.Value(0)).current;
  const [reducedMotion, setReducedMotion] = useState(false);
  useEffect(() => {
    let mounted = true;
    void AccessibilityInfo.isReduceMotionEnabled().then(value => { if (mounted) setReducedMotion(value); }).catch(() => {});
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", setReducedMotion);
    return () => { mounted = false; subscription.remove(); };
  }, []);
  useEffect(() => {
    pulse.setValue(0);
    if (!hasRunning || reducedMotion) return;
    const animation = Animated.loop(Animated.timing(pulse, {
      toValue: 1, duration: 1800, easing: Easing.linear, useNativeDriver: layout.platform !== "web", isInteraction: false,
    }));
    animation.start();
    return () => animation.stop();
  }, [hasRunning, reducedMotion, pulse, layout.platform]);
  const edges: GraphEdge[] = [];
  for (const group of groups) if (included.has(group.key)) for (const child of group.items) if (included.has(child.id)) edges.push({ from: group.key, to: child.id, waiting: false });
  const roles = new Map(roleGroups.flatMap(group => group.items.map(ref => [ref.id, group.key] as const)));
  const pairs = reviewPairs(edges.map(edge => ({ id: edge.to, parent: edge.from, role: roles.get(edge.to) ?? "" })));
  const pairRoles = new Map(pairs.flatMap(pair => [[pair.implementer, 0], [pair.reviewer, 1]] as const));
  const dimensions = { width: detailed ? 208 : 164, height: 104 };
  const nodes = agents.map(ref => ({ id: ref.id, ...dimensions }));
  // Keep the review pair adjacent in the sibling order without adding a
  // dependency cycle to the native delegation graph.
  const orderedEdges = [...edges].sort((a, b) => (pairRoles.get(a.to) ?? 2) - (pairRoles.get(b.to) ?? 2));
  const graph = layoutTeam(nodes, orderedEdges);
  const fitZoom = Math.max(0.15, Math.min(1,
    canvasWidth > 0 && graph.width > 0 ? canvasWidth / graph.width : 1,
    canvasHeight > 0 && graph.height > 0 ? canvasHeight / graph.height : 1));
  const scale = zoom ?? fitZoom;
  const changeZoom = (delta: number) => setZoom(current => Math.max(0.15, Math.min(1.5, Math.round(((current ?? fitZoom) + delta) * 10) / 10)));
  const hasNodes = nodes.length > 0;
  useEffect(() => {
    if (layout.platform !== "web" || !hasNodes) return;
    type WheelEvent = { deltaY: number; preventDefault(): void };
    const element = canvas.current as unknown as {
      addEventListener?(type: string, listener: (event: WheelEvent) => void, options: { passive: boolean }): void;
      removeEventListener?(type: string, listener: (event: WheelEvent) => void): void;
    } | null;
    const wheel = (event: WheelEvent) => {
      if (!event.deltaY) return;
      event.preventDefault();
      setZoom(current => Math.max(0.15, Math.min(1.5, Math.round(((current ?? fitZoom) - Math.sign(event.deltaY) * 0.1) * 10) / 10)));
    };
    element?.addEventListener?.("wheel", wheel, { passive: false });
    return () => element?.removeEventListener?.("wheel", wheel);
  }, [layout.platform, hasNodes, fitZoom]);
  const { colors } = theme;
  const gridStep = 28;
  const dotOffset = (value: number) => ((value % gridStep) + gridStep) % gridStep;
  const toggle = (label: string, active: boolean, action: () => void) => (
    <Pressable accessibilityRole="button" accessibilityState={{ selected: active }} onPress={action} style={{ paddingHorizontal: 8, paddingVertical: 5, borderRadius: 6, backgroundColor: active ? colors.surface2 : colors.surface0 }}>
        <Text selectable={false} style={{ fontSize: 11, color: colors.foreground }}>{label}</Text>
    </Pressable>
  );
  const openAgent = navigation ? (id: string) => navigation.openAgent({ agentId: id }) : undefined;
  return (
    <View style={{ flex: 1, minHeight: 0, gap: 5, marginTop: 4 }}>
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", justifyContent: "space-between", gap: 6, zIndex: 2 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <View style={{ zIndex: 2 }}>
            <Pressable accessibilityRole="button" accessibilityLabel="Display settings" accessibilityState={{ expanded: showDisplaySettings }} onPress={() => setShowDisplaySettings(value => !value)} style={{ padding: 5, borderRadius: 6, backgroundColor: showClosed || showDisplaySettings ? colors.surface2 : colors.surface0 }}>
              <Icon name="Settings" size={15} color={colors.foreground} />
            </Pressable>
            {showDisplaySettings ? <View style={{ position: "absolute", left: 0, top: 30, width: 210, padding: 4, borderWidth: 1, borderColor: colors.border, borderRadius: 8, backgroundColor: colors.surface0, elevation: 4 }}>
              <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: detailed }} onPress={() => { setDetailed(value => !value); setShowDisplaySettings(false); }} style={{ flexDirection: "row", alignItems: "center", gap: 8, padding: 9 }}>
                <Icon name={detailed ? "CheckSquare" : "Square"} size={16} color={colors.foreground} />
                <Text style={{ color: colors.foreground, fontSize: 12 }}>Detailed cards</Text>
              </Pressable>
              <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: showClosed }} onPress={() => { setShowClosed(value => !value); setShowDisplaySettings(false); }} style={{ flexDirection: "row", alignItems: "center", gap: 8, padding: 9 }}>
                <Icon name={showClosed ? "CheckSquare" : "Square"} size={16} color={colors.foreground} />
                <Text style={{ color: colors.foreground, fontSize: 12 }}>Show closed sessions</Text>
              </Pressable>
            </View> : null}
          </View>
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", alignItems: "center", gap: 6, marginLeft: "auto", maxWidth: "100%", flexShrink: 1 }}>
          <Text selectable={false} style={{ color: colors.foregroundMuted, fontSize: 11 }}>{agents.length} sessions</Text>
          {[["Running", colors.statusSuccess], ["Waiting", colors.accent], ["Permission", colors.statusWarning], ["Completed", colors.statusSuccess], ["Error", colors.statusDanger]].map(([label, color]) => <View key={label} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <Animated.View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: color, opacity: label === "Running" && hasRunning ? pulse.interpolate({ inputRange: [0, 0.5, 1], outputRange: [1, 0.3, 1] }) : 1 }} />
            <Text selectable={false} style={{ color: colors.foregroundMuted, fontSize: 11 }}>{label}</Text>
          </View>)}
          <Text selectable={false} style={{ color: colors.foregroundMuted, fontSize: 10 }}>Solid: delegated</Text>
          {pairs.length ? <Text selectable={false} style={{ color: colors.accent, fontSize: 10 }}>Dashed: review pair</Text> : null}
        </View>
      </View>
      {hasNodes ? <View ref={canvas} {...drag.panHandlers} style={{ flex: 1, minHeight: 100, overflow: "hidden", backgroundColor: colors.surface1, borderRadius: 10, borderWidth: 1, borderColor: colors.border }} onLayout={event => {
        setCanvasWidth(event.nativeEvent.layout.width);
        setCanvasHeight(event.nativeEvent.layout.height);
      }}>
        <View pointerEvents="none" style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0 }}>
          {Array.from({ length: Math.ceil(canvasHeight / gridStep) + 1 }, (_, row) => Array.from({ length: Math.ceil(canvasWidth / gridStep) + 1 }, (_, column) => <View key={`${row}:${column}`}
            style={{ position: "absolute", top: row * gridStep + dotOffset(pan.y), left: column * gridStep + dotOffset(pan.x), width: 2, height: 2, borderRadius: 1, backgroundColor: colors.foregroundMuted, opacity: 0.19 }} />))}
        </View>
        <View style={{ width: graph.width, height: graph.height, position: "absolute", left: Math.max(0, (canvasWidth - 2 - graph.width * scale) / 2) + pan.x, top: Math.max(0, (canvasHeight - 2 - graph.height * scale) / 2) + pan.y, transformOrigin: "top left", transform: [{ scale }] }}>
          {edges.map(edge => {
            const from = graph.positions.get(edge.from), to = graph.positions.get(edge.to);
            if (!from || !to) return null;
            const x1 = from.left + from.width, x2 = to.left, y1 = from.top + from.height / 2, y2 = to.top + to.height / 2, middle = (x1 + x2) / 2;
            const active = runningIds.has(edge.to);
            const border = { position: "absolute" as const, borderColor: active ? colors.statusSuccess : colors.foregroundMuted, borderStyle: edge.waiting ? "dashed" as const : "solid" as const, opacity: active ? 1 : 0.55 };
            return <View key={`${edge.from}:${edge.to}`} pointerEvents="none" style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }}>
              <View style={{ ...border, left: Math.min(x1, middle), top: y1, width: Math.abs(middle - x1), borderTopWidth: 1 }} />
              <View style={{ ...border, left: middle, top: Math.min(y1, y2), height: Math.abs(y2 - y1), borderLeftWidth: 1 }} />
              <View style={{ ...border, left: Math.min(middle, x2), top: y2, width: Math.abs(x2 - middle), borderTopWidth: 1 }} />
              {active && !reducedMotion ? <Animated.View style={{ position: "absolute", left: -4, top: -4, width: 8, height: 8, borderRadius: 4, backgroundColor: colors.statusSuccess, borderWidth: 1, borderColor: colors.foreground,
                transform: [
                  { translateX: pulse.interpolate({ inputRange: [0, 1 / 3, 2 / 3, 1], outputRange: [x1, middle, middle, x2] }) },
                  { translateY: pulse.interpolate({ inputRange: [0, 1 / 3, 2 / 3, 1], outputRange: [y1, y1, y2, y2] }) },
                ] }} /> : null}
            </View>;
          })}
          {pairs.map(pair => {
            const implementer = graph.positions.get(pair.implementer);
            const reviewer = graph.positions.get(pair.reviewer);
            if (!implementer || !reviewer) return null;
            const top = Math.min(implementer.top + implementer.height / 2, reviewer.top + reviewer.height / 2);
            const bottom = Math.max(implementer.top + implementer.height / 2, reviewer.top + reviewer.height / 2);
            const x = Math.max(implementer.left + implementer.width, reviewer.left + reviewer.width) + 8;
            return <View key={`review:${pair.implementer}:${pair.reviewer}`} pointerEvents="none" style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }}>
              {[implementer, reviewer].map((node, index) => <View key={index} style={{ position: "absolute", left: node.left + node.width, top: node.top + node.height / 2, width: x - node.left - node.width, borderTopWidth: 1, borderColor: colors.accent, borderStyle: "dashed" }} />)}
              <View style={{ position: "absolute", left: x, top, height: bottom - top, borderLeftWidth: 1, borderColor: colors.accent, borderStyle: "dashed" }} />
            </View>;
          })}
          {agents.map(ref => <View key={ref.key} style={{ position: "absolute", ...graph.positions.get(ref.id)! }}><AgentCard agentRef={ref} theme={theme} detailed={detailed} openAgent={openAgent} pulse={pulse} waitingOn={workspaceWaiting?.get(ref.id) ?? linkedWaiting?.get(ref.id)} /></View>)}
        </View>
        <View style={{ position: "absolute", right: 10, bottom: 10, flexDirection: "row", alignItems: "center", gap: 4, padding: 4, backgroundColor: colors.surface0, borderWidth: 1, borderColor: colors.border, borderRadius: 8, elevation: 3 }}>
          {toggle("−", false, () => changeZoom(-0.1))}
          <Text selectable={false} style={{ color: colors.foreground, fontSize: 11, minWidth: 32, textAlign: "center" }}>{Math.round(scale * 100)}%</Text>
          {toggle("+", false, () => changeZoom(0.1))}
          <View style={{ width: 1, height: 18, backgroundColor: colors.border }} />
          {toggle("Fit", zoom === null && pan.x === 0 && pan.y === 0, () => { setZoom(null); setPan({ x: 0, y: 0 }); })}
        </View>
      </View> : <Text selectable={false} style={{ color: colors.foregroundMuted }}>No configured team or native sessions.</Text>}
    </View>
  );
}
