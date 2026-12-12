import { test } from "node:test";
import assert from "node:assert/strict";
import { stopNativeTeam } from "../server/team-stop";
import type { PaseoApi, PaseoAgent } from "../server/paseo-types";

test("Mission cancellation interrupts the entire native subtree without touching unrelated agents", async () => {
  const agents = new Map([
    ["root", { id: "root", status: "running", workspaceId: "execution", cwd: "/project", pendingPermissions: [], labels: {} }],
    ["child", { id: "child", status: "running", workspaceId: "execution", cwd: "/project", pendingPermissions: [], labels: { "paseo.parent-agent-id": "root" } }],
    ["sibling", { id: "sibling", status: "running", workspaceId: "execution", cwd: "/project", pendingPermissions: [], labels: { "paseo.parent-agent-id": "root" } }],
    ["grandchild", { id: "grandchild", status: "running", workspaceId: "execution", cwd: "/project", pendingPermissions: [], labels: { "paseo.parent-agent-id": "child" }, background: true }],
    ["unrelated", { id: "unrelated", status: "running", workspaceId: "execution", cwd: "/project", pendingPermissions: [], labels: {} }],
  ]);
  const interrupted: string[] = [];
  const stopped: string[] = [];
  const withdrawn: string[] = [];
  const denied: string[] = [];
  const background = new Map([["grandchild", [{ id: "job", canStop: true }]]]);
  const queues = new Map([["child", [{ id: "queued-task" }]]]);
  let transientInventoryFailures = 0;
  let closedInventoryUnavailable = false;
  Object.assign(agents.get("child")!, { pendingPermissions: [{ id: "pending-approval" }] });
  const paseo = {
    agents: {
      list: async ({ filter }: any) => {
        assert.equal(filter.includeBackground, true);
        return {
          entries: [...agents.values()].filter(agent => agent.labels["paseo.parent-agent-id"] === filter.labels["paseo.parent-agent-id"]).map(agent => ({ agent })),
          pageInfo: {},
        };
      },
      ref: (id: string) => ({
        refresh: async () => ({ agent: agents.get(id) }),
        reload: async () => {
          interrupted.push(id);
          const agent = agents.get(id)!;
          agent.status = "idle";
          return { agent };
        },
        queue: {
          list: async () => ({ held: false, items: queues.get(id) ?? [] }),
          withdraw: async (messageId: string) => {
            withdrawn.push(messageId);
            queues.delete(id);
          },
        },
        respondToPermission: async ({ requestId, response }: any) => {
          assert.equal(response.behavior, "deny");
          denied.push(requestId);
          agents.get(id)!.pendingPermissions = [];
        },
        backgroundWork: {
          list: async () => {
            if (closedInventoryUnavailable && agents.get(id)?.status === "closed")
              throw new Error("Background work inventory is unavailable");
            if (id === "root" && transientInventoryFailures > 0) {
              transientInventoryFailures--;
              throw new Error("Background work inventory temporarily unavailable");
            }
            return background.get(id) ?? [];
          },
          stop: async (item: { id: string }) => {
            stopped.push(item.id);
            background.delete(id);
          },
        },
      }),
    },
  } as unknown as PaseoApi;
  await stopNativeTeam(agents.get("root") as unknown as PaseoAgent, paseo);
  assert.deepEqual(interrupted.sort(), ["child", "grandchild", "root", "sibling"]);
  assert.deepEqual(stopped, ["job"]);
  assert.deepEqual(withdrawn, ["queued-task"]);
  assert.deepEqual(denied, ["pending-approval"]);
  assert.equal(agents.get("unrelated")?.status, "running");

  agents.get("root")!.status = "running";
  background.set("root", [{ id: "cannot-stop", canStop: false }]);
  await assert.rejects(stopNativeTeam(agents.get("root") as unknown as PaseoAgent, paseo), /cannot-stop.*not stoppable/);
  assert.equal(agents.get("root")?.status, "idle");
  background.delete("root");
  transientInventoryFailures = 2;
  await stopNativeTeam(agents.get("root") as unknown as PaseoAgent, paseo);
  transientInventoryFailures = 3;
  await assert.rejects(stopNativeTeam(agents.get("root") as unknown as PaseoAgent, paseo), /root: verify stopped:.*inventory/);
  await stopNativeTeam(agents.get("root") as unknown as PaseoAgent, paseo);
  assert.equal(agents.get("unrelated")?.status, "running");
  agents.get("child")!.status = "closed";
  closedInventoryUnavailable = true;
  queues.set("child", [{ id: "closed-queued-task" }]);
  await stopNativeTeam(agents.get("root") as unknown as PaseoAgent, paseo);
  assert.ok(withdrawn.includes("closed-queued-task"));
  Object.assign(agents.get("child")!, { backgroundWork: { count: 1 } });
  await assert.rejects(stopNativeTeam(agents.get("root") as unknown as PaseoAgent, paseo), /Background work inventory is unavailable/);
});
