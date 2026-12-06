import { useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import type { MissionRun } from "../shared/contract";
import { orderedMissions, type MissionWork } from "../shared/mission-state";

export function MissionList({ works, runs, boundWork, theme, onSelect }: {
  works: MissionWork[];
  runs: MissionRun[];
  boundWork: unknown;
  theme: PluginTheme;
  onSelect: (id: string) => void;
}) {
  const [filter, setFilter] = useState("All");
  const entries = orderedMissions(works, runs);
  const next = entries.find(entry => entry.status === "Ready");
  const visible = entries.filter(({ status }) => filter === "All" ||
    (filter === "Active" && ["Running", "Ready", "Paused", "Blocked", "Cancellation pending", "Waiting for permission", "Permission denied", "Runtime failure", "Waiting for user verification", "User verification failed"].includes(status)) ||
    (filter === "Draft" && ["Draft", "Needs discussion"].includes(status)) ||
    (filter === "Closed" && ["Completed", "Archived", "Cancelled"].includes(status)));
  const muted = { color: theme.colors.foregroundMuted };
  return <View style={{ gap: 8 }}>
    {next ? <Pressable accessibilityRole="button" onPress={() => onSelect(next.work.id)}>
      <Text style={{ color: theme.colors.accent }}>Next ready: {next.work.title} ›</Text>
    </Pressable> : null}
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {["All", "Active", "Draft", "Closed"].map(value => <Pressable key={value}
        accessibilityRole="button" accessibilityState={{ selected: filter === value }}
        onPress={() => setFilter(value)} style={{ padding: 7, borderRadius: 6, backgroundColor: filter === value ? theme.colors.surface2 : theme.colors.surface1 }}>
        <Text style={{ color: theme.colors.foreground }}>{value}</Text>
      </Pressable>)}
    </View>
    {visible.map(({ work, status }) => {
      const total = work.checklist?.length ?? 0;
      const settled = work.checklist?.filter(task => ["completed", "skipped"].includes(task.status)).length ?? 0;
      const color = ["Running", "Completed"].includes(status) ? theme.colors.statusSuccess :
        ["Blocked", "Paused", "Needs discussion", "Cancellation pending", "Waiting for permission", "Permission denied", "Runtime failure", "Waiting for user verification", "User verification failed"].includes(status) ? theme.colors.statusWarning : theme.colors.accent;
      return <Pressable key={work.id} accessibilityRole="button" onPress={() => onSelect(work.id)}
        style={{ padding: 12, gap: 6, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 8, backgroundColor: theme.colors.surface1 }}>
        <Text style={{ color }}>● {status}</Text>
        <Text style={{ color: theme.colors.foreground, fontWeight: "600" }}>{work.title} ›</Text>
        {total > 0 ? <>
          <View style={{ height: 4, borderRadius: 2, backgroundColor: theme.colors.border }}>
            <View style={{ height: 4, borderRadius: 2, backgroundColor: color, width: `${100 * settled / total}%` }} />
          </View>
          <Text style={muted}>{settled}/{total} tasks settled</Text>
        </> : null}
        <Text style={muted}>{runs.some(run => run.workId === work.id) ? "Orchestrator" : boundWork === work.id ? "Bound to current agent" : "Unassigned"}</Text>
      </Pressable>;
    })}
    {!visible.length ? <Text style={muted}>No missions in this view.</Text> : null}
  </View>;
}

export function MissionSection({ title, theme, children, open, onToggle }: {
  title: string; theme: PluginTheme; children: ReactNode; open?: boolean; onToggle?: (open: boolean) => void;
}) {
  const [localExpanded, setLocalExpanded] = useState(false);
  const expanded = open ?? localExpanded;
  return <View style={{ marginVertical: 5, borderTopWidth: 1, borderColor: theme.colors.border }}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => onToggle ? onToggle(!expanded) : setLocalExpanded(!expanded)} style={{ paddingVertical: 9 }}>
      <Text style={{ color: theme.colors.foreground, fontWeight: "600" }}>{expanded ? "▾" : "▸"} {title}</Text>
    </Pressable>
    {expanded ? children : null}
  </View>;
}

export function MissionEntry({ title, status, color, theme, onEvidence, children }: {
  title: string;
  status: string;
  color: string;
  theme: PluginTheme;
  onEvidence?: () => void;
  children?: ReactNode;
}) {
  return <View style={{ padding: 10, marginVertical: 4, gap: 6, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 8, backgroundColor: theme.colors.surface1 }}>
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
      <View style={{ borderRadius: 4, paddingHorizontal: 6, paddingVertical: 3, backgroundColor: theme.colors.surface2 }}>
        <Text style={{ color, fontSize: 11, fontWeight: "600" }}>{status}</Text>
      </View>
      {onEvidence ? <Pressable accessibilityRole="button" accessibilityLabel={`View evidence for ${title}`} onPress={onEvidence} style={{ padding: 4 }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>Evidence ↗</Text>
      </Pressable> : null}
    </View>
    <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "500" }}>{title}</Text>
    {children}
  </View>;
}
