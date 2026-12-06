import { Pressable, Text, TextInput, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import type { z } from "zod";
import { objectiveSchema, pendingTaskSchema } from "../shared/contract";

export type WorkEditorValue =
  | { operation: "propose_mission"; value: z.infer<typeof objectiveSchema> }
  | { operation: "add_task" | "edit_task"; value: z.infer<typeof pendingTaskSchema> }
  | { operation: "remove_task"; value: string };

export function WorkEditorFields({ editor, theme, disabled, onChange }: {
  editor: WorkEditorValue;
  theme: PluginTheme;
  disabled: boolean;
  onChange: (value: WorkEditorValue) => void;
}) {
  const { colors } = theme;
  const field = (label: string, value: string, update: (value: string) => void, multiline = false, readOnly = false) => (
    <View style={{ gap: 5 }}>
      <Text style={{ color: colors.foregroundMuted, fontWeight: "600", fontSize: 12 }}>{label}</Text>
      <TextInput accessibilityLabel={label} editable={!disabled && !readOnly} multiline={multiline}
        value={value} onChangeText={update}
        style={{ color: colors.foreground, backgroundColor: colors.surface1, borderColor: colors.border, borderWidth: 1, borderRadius: 7, padding: 10, minHeight: multiline ? 76 : 42, textAlignVertical: "top" }} />
    </View>
  );
  const action = (label: string, onPress: () => void) => (
    <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress} style={{ padding: 9, borderRadius: 6, backgroundColor: colors.surface2 }}>
      <Text style={{ color: colors.foreground }}>{label}</Text>
    </Pressable>
  );
  if (editor.operation === "remove_task")
    return <Text style={{ color: colors.foreground }}>Remove pending task {editor.value}? The stored checklist changes only after confirmation.</Text>;
  if (editor.operation === "propose_mission") {
    const value = editor.value;
    const update = (patch: Partial<typeof value>) => onChange({ ...editor, value: { ...value, ...patch } });
    return <View style={{ gap: 12 }}>
      {field("Objective", value.objective, objective => update({ objective }), true)}
      {(["constraints", "non_goals", "decisions"] as const).map(key => <View key={key}>{field(
        `${key === "non_goals" ? "Non-goals" : key[0].toUpperCase() + key.slice(1)} (one per line)`,
        value[key]?.join("\n") ?? "", text => update({ [key]: text.split("\n") }), true
      )}</View>)}
      <Text style={{ color: colors.foreground, fontWeight: "600" }}>Acceptance criteria</Text>
      {value.acceptance.map((criterion, index) => (
        <View key={index} style={{ gap: 6, padding: 10, borderColor: colors.border, borderWidth: 1, borderRadius: 8 }}>
          {field("Criterion ID", criterion.id, id => update({ acceptance: value.acceptance.map((entry, n) => n === index ? { ...entry, id } : entry) }))}
          {field("Acceptance condition", criterion.text, text => update({ acceptance: value.acceptance.map((entry, n) => n === index ? { ...entry, text } : entry) }), true)}
          {action("Remove criterion", () => update({ acceptance: value.acceptance.filter((_, n) => n !== index) }))}
        </View>
      ))}
      {action("Add criterion", () => update({ acceptance: [...value.acceptance, { id: "", text: "" }] }))}
    </View>;
  }
  const value = editor.value;
  const update = (patch: Partial<typeof value>) => onChange({ ...editor, value: { ...value, ...patch } });
  return <View style={{ gap: 12 }}>
    {field("Task ID", value.id, id => update({ id }), false, editor.operation === "edit_task")}
    {field("Title", value.title, title => update({ title }))}
    {field("Phase", value.phase ?? "", phase => update({ phase }))}
    {field("Notes", value.notes ?? "", notes => update({ notes }), true)}
    {field("Acceptance IDs (one per line)", value.acceptance?.join("\n") ?? "", text => update({ acceptance: text.split("\n") }), true)}
  </View>;
}
