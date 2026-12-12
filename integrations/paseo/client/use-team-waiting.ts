import { useEffect, useState } from "react";
import { usePaseo } from "@getpaseo/plugin/client";
import { waitingCount } from "./team-status";

export function useTeamWaiting(hostId: string, workspaceId?: string) {
  const { agents } = usePaseo();
  const [activity, setActivity] = useState<{
    hostId: string;
    workspaceId: string;
    counts: ReadonlyMap<string, number>;
  }>();

  useEffect(() => {
    if (!workspaceId) return;
    setActivity(undefined);
    const filter = { workspaceId, includeArchived: false };
    let stopped = false;
    let release: (() => void) | undefined;
    let counts = new Map<string, number>();
    let changesDuringPaging: Set<string> | undefined;
    const publish = () => setActivity({ hostId, workspaceId, counts: new Map(counts) });

    // The panel's useAgent snapshot omits waitingOn, but the agent directory
    // carries it and sends a fresh snapshot after reconnecting.
    void agents.list({ filter, subscribe: {} }).then(({ subscription }) => {
      if (stopped) return subscription.release();
      const unsubscribe = subscription.subscribe({
        snapshot({ entries, pageInfo }) {
          const snapshotCounts = new Map<string, number>();
          counts = snapshotCounts;
          const changed = new Set<string>();
          changesDuringPaging = pageInfo.nextCursor ? changed : undefined;
          const addEntries = (page: typeof entries) => {
            for (const { agent } of page) {
              if (agent.workspaceId === workspaceId && !changed.has(agent.id))
                counts.set(agent.id, waitingCount(agent));
            }
            publish();
          };
          addEntries(entries);
          if (!pageInfo.nextCursor) return;
          void (async () => {
            let cursor = pageInfo.nextCursor;
            while (cursor) {
              const next = await agents.list({ filter, page: { limit: 200, cursor } });
              if (stopped || counts !== snapshotCounts) return;
              addEntries(next.entries);
              cursor = next.pageInfo.nextCursor;
            }
          })().catch(() => { /* Keep the live updates and the pages already loaded. */ }).finally(() => {
            if (changesDuringPaging === changed) changesDuringPaging = undefined;
          });
        },
        update(message) {
          if (message.type !== "agent_update") return;
          const update = message.payload;
          if (update.kind === "remove") {
            changesDuringPaging?.add(update.agentId);
            if (counts.delete(update.agentId)) publish();
            return;
          }
          const { agent } = update;
          if (agent.workspaceId !== workspaceId) {
            changesDuringPaging?.add(agent.id);
            if (counts.delete(agent.id)) publish();
            return;
          }
          changesDuringPaging?.add(agent.id);
          const count = waitingCount(agent);
          if (counts.get(agent.id) !== count) {
            counts.set(agent.id, count);
            publish();
          }
        },
        error() {
          counts = new Map();
          changesDuringPaging = undefined;
          setActivity(undefined);
        },
      });
      release = () => {
        unsubscribe();
        void subscription.release().catch(() => {});
      };
    }).catch(() => { /* The dashboard can still render without activity counts. */ });
    return () => {
      stopped = true;
      release?.();
    };
  }, [agents, hostId, workspaceId]);

  return activity?.hostId === hostId && activity.workspaceId === workspaceId ? activity.counts : undefined;
}
