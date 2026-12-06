import { useRef, useState } from "react";
import { PanResponder, Platform, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";

type RowLayout = { y: number; height: number };
type WebDragTransfer = {
  setData(type: string, value: string): void;
  getData(type: string): string;
  types: readonly string[];
  effectAllowed: string;
  dropEffect: string;
};

export function QueueReorderHandle({ id, ids, layouts, disabled, theme, onReorder }: {
  id: string;
  ids: string[];
  layouts: ReadonlyMap<string, RowLayout>;
  disabled: boolean;
  theme: PluginTheme;
  onReorder: (expectedEntryIds: string[], entryIds: string[]) => void;
}) {
  const latest = useRef({ ids, layouts, disabled, onReorder });
  latest.current = { ids, layouts, disabled, onReorder };
  const drag = useRef<{ ids: string[]; centers: number[] } | null>(null);
  const [dragging, setDragging] = useState(false);
  const responder = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => !latest.current.disabled,
    onPanResponderGrant: () => {
      const order = [...latest.current.ids];
      const rows = order.map(entry => latest.current.layouts.get(entry));
      if (rows.some(row => !row)) return;
      drag.current = { ids: order, centers: rows.map(row => row!.y + row!.height / 2) };
      setDragging(true);
    },
    onPanResponderRelease: (_, gesture) => {
      const snapshot = drag.current;
      drag.current = null;
      setDragging(false);
      if (!snapshot || latest.current.disabled) return;
      const from = snapshot.ids.indexOf(id);
      const position = snapshot.centers[from] + gesture.dy;
      let to = from;
      while (to > 0 && position < snapshot.centers[to - 1]) to--;
      while (to < snapshot.ids.length - 1 && position > snapshot.centers[to + 1]) to++;
      if (to === from) return;
      const order = [...snapshot.ids];
      order.splice(from, 1);
      order.splice(to, 0, id);
      latest.current.onReorder(snapshot.ids, order);
    },
    onPanResponderTerminate: () => { drag.current = null; setDragging(false); },
  })).current;
  if (Platform.OS === "web") return <div
    draggable={!disabled}
    aria-label={`Drag to reorder queue item ${id}`}
    onDragStart={event => {
      const transfer = event.dataTransfer as WebDragTransfer;
      transfer.setData("application/x-ramblings-queue", JSON.stringify({ id, ids }));
      transfer.effectAllowed = "move";
      setDragging(true);
    }}
    onDragEnd={() => setDragging(false)}
    onDragOver={event => {
      const transfer = event.dataTransfer as WebDragTransfer;
      if (!disabled && transfer.types.includes("application/x-ramblings-queue")) {
        event.preventDefault();
        transfer.dropEffect = "move";
      }
    }}
    onDrop={event => {
      event.preventDefault();
      if (disabled) return;
      try {
        const snapshot = JSON.parse((event.dataTransfer as WebDragTransfer).getData("application/x-ramblings-queue")) as { id: string; ids: string[] };
        const from = snapshot.ids.indexOf(snapshot.id);
        const to = snapshot.ids.indexOf(id);
        if (from < 0 || to < 0 || from === to) return;
        const order = [...snapshot.ids];
        order.splice(from, 1);
        order.splice(to, 0, snapshot.id);
        onReorder(snapshot.ids, order);
      } catch { /* Ignore unrelated or malformed drag data. */ }
    }}
    style={{ padding: 9, alignSelf: "flex-start", borderRadius: 6, backgroundColor: dragging ? theme.colors.surface2 : theme.colors.surface1, opacity: disabled ? 0.4 : 1, cursor: disabled ? "default" : "grab", color: theme.colors.foregroundMuted, fontSize: 14 }}>
    ☰ Drag to reorder
  </div>;
  return <View {...responder.panHandlers} accessibilityLabel={`Drag to reorder queue item ${id}`}
    style={{ padding: 9, alignSelf: "flex-start", borderRadius: 6, backgroundColor: dragging ? theme.colors.surface2 : theme.colors.surface1, opacity: disabled ? 0.4 : 1 }}>
    <Text style={{ color: theme.colors.foregroundMuted }}>☰ Drag to reorder</Text>
  </View>;
}
