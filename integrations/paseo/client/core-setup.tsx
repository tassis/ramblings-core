import { useState, type ReactNode } from "react";
import { ActivityIndicator, Pressable, ScrollView, Text, View } from "react-native";
import { useRpc } from "@getpaseo/plugin/client";
import { copyText } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { PluginTheme } from "@getpaseo/plugin";
import { coreStatusRpc } from "../shared/contract";

export function useCoreStatus(hostId: string) {
  const rpc = useRpc(coreStatusRpc);
  return useQuery({
    queryKey: ["ramblings-core-status", hostId],
    queryFn: () => rpc({}),
    refetchInterval: 10000,
    retry: false,
  });
}

export function CoreSetupGate({ hostId, theme, children }: { hostId: string; theme: PluginTheme; children: ReactNode }) {
  const query = useCoreStatus(hostId);
  const cache = useQueryClient();
  const [message, setMessage] = useState("");
  const status = query.data;
  if (status?.status === "ready" && !query.error) return <>{children}</>;
  const text = { color: theme.colors.foreground };
  const muted = { color: theme.colors.foregroundMuted };
  const button = (label: string, onPress: () => void, disabled = false) =>
    <Pressable accessibilityRole="button" onPress={onPress} disabled={disabled}
      style={{ backgroundColor: theme.colors.surface2, padding: 12, borderRadius: 7, opacity: disabled ? 0.5 : 1 }}>
      <Text style={text}>{label}</Text>
    </Pressable>;
  return <ScrollView style={{ flex: 1, backgroundColor: theme.colors.surface0 }} contentContainerStyle={{ padding: 16, gap: 12 }}>
    <Text accessibilityRole="header" style={{ ...text, fontSize: 20, fontWeight: "600" }}>Ramblings Setup</Text>
    {query.isPending ? <ActivityIndicator color={theme.colors.accent} /> : null}
    {query.error ? <Text style={{ color: theme.colors.statusDanger }}>Could not check the daemon: {String(query.error)}</Text> : null}
    {status ? <>
      <Text style={{ color: theme.colors.statusWarning }}>{status.detail}</Text>
      <Text style={text}>Daemon platform: {status.platform} / {status.arch}</Text>
      <Text style={text}>Required Core: {status.required} · Detected: {status.version ?? "Unavailable"}</Text>
      <Text selectable style={muted}>Executable: {status.executable}</Text>
      <Text style={text}>Run the following command yourself on the daemon host, using {status.platform === "win32" ? "PowerShell" : "Bash"}. It verifies the installer checksum before running it. Ramblings does not download or install anything from this panel.</Text>
      {status.command ? <>
        <Text selectable style={{ ...text, fontSize: 12, padding: 10, backgroundColor: theme.colors.surface1 }}>{status.command}</Text>
        {button("Copy command", () => void copyText(status.command!).then(() => setMessage("Copied. Run it on the daemon host.")).catch(error => setMessage(String(error))))}
      </> : <Text style={muted}>No installer is available for this platform.</Text>}
      <Text style={muted}>If the binary is already installed, configure the daemon's PATH or RAMBLINGS_BIN to its absolute executable path. Restart or reload the daemon environment as needed; do not change the client device's PATH.</Text>
    </> : null}
    {message ? <Text style={muted}>{message}</Text> : null}
    {button(query.isFetching ? "Checking…" : "Check again", () => {
      setMessage("");
      void query.refetch().then(result => {
        if (result.data?.status === "ready") void cache.invalidateQueries({ predicate: entry => entry.queryKey[0] !== "ramblings-core-status" && String(entry.queryKey[0]).startsWith("ramblings-") });
      });
    }, query.isFetching)}
  </ScrollView>;
}
