import { test } from "node:test";
import assert from "node:assert/strict";
import { layoutTeam, reviewPairs } from "../client/team-graph-layout";
import { teamAgentStatus, waitingCount } from "../client/team-status";

test("Team cards use native waiting counts without overriding active or permission states", () => {
  const ready = { status: "idle", attentionReason: "finished" } as const;
  assert.equal(waitingCount({ waitingOn: 2, backgroundWork: { count: 1 } }), 2);
  assert.equal(waitingCount({ waitingOn: 0, backgroundWork: { count: 1 } }), 0);
  assert.equal(waitingCount({ backgroundWork: { count: 1, runningCount: 0 } }), 0);
  assert.equal(waitingCount({ backgroundWork: { count: 1 } }), 1);
  assert.equal(waitingCount({}), 0);
  assert.equal(teamAgentStatus(ready, false, 1), "Waiting");
  assert.equal(teamAgentStatus(ready, true, 1), "Waiting");
  assert.equal(teamAgentStatus(ready, false, 0), "Ready to review");
  assert.equal(teamAgentStatus(ready, true, 0), "Completed");
  assert.equal(teamAgentStatus({ ...ready, status: "running" }, false, 1), "Running");
  assert.equal(teamAgentStatus({ ...ready, attentionReason: "permission" }, false, 1), "Permission needed");
  assert.equal(teamAgentStatus({ ...ready, status: "closed" }, false, 1), "Closed");
});

test("Review pairs link unambiguous siblings and never cross teams", () => {
  const children = [
    { id: "implementer", role: "implementer", parent: "lead" },
    { id: "reviewer", role: "reviewer", parent: "lead" },
    { id: "other", role: "reviewer", parent: "other-lead" },
  ];
  assert.deepEqual(reviewPairs(children), [{ implementer: "implementer", reviewer: "reviewer" }]);
  assert.deepEqual(reviewPairs([...children, { id: "duplicate", role: "reviewer", parent: "lead" }]), []);
});

test("Dagre places native and waiting branches left to right without overlap", () => {
  const nodes = ["orchestrator", "explorer-1", "explorer-2", "reviewer", "waiting:implementer", "orphan"].map(id => ({ id, width: 200, height: 104 }));
  const result = layoutTeam(nodes, [
    { from: "orchestrator", to: "explorer-1", waiting: false },
    { from: "orchestrator", to: "explorer-2", waiting: false },
    { from: "explorer-1", to: "reviewer", waiting: false },
    { from: "orchestrator", to: "waiting:implementer", waiting: true },
    { from: "missing", to: "orphan", waiting: false },
  ]);
  assert.equal(result.positions.size, nodes.length);
  const root = result.positions.get("orchestrator")!;
  assert.ok(result.positions.get("explorer-1")!.left > root.left + root.width);
  assert.ok(result.positions.get("reviewer")!.left > result.positions.get("explorer-1")!.left);
  const cards = [...result.positions.values()];
  for (const [index, card] of cards.entries()) {
    assert.ok(card.left >= 0 && card.top >= 0);
    assert.ok(card.left + card.width <= result.width && card.top + card.height <= result.height);
    for (const other of cards.slice(index + 1))
      assert.ok(card.left + card.width <= other.left || other.left + other.width <= card.left ||
        card.top + card.height <= other.top || other.top + other.height <= card.top);
  }
});
