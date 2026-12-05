import { Graph, layout } from "@dagrejs/dagre";

export type GraphNode = { id: string; width: number; height: number };
export type GraphEdge = { from: string; to: string; waiting: boolean };
export type ReviewPair = { implementer: string; reviewer: string };

export function reviewPairs(children: { id: string; role: string; parent: string }[]): ReviewPair[] {
  const pairs: ReviewPair[] = [];
  for (const implementer of children.filter(child => child.role === "implementer")) {
    const reviewers = children.filter(child => child.parent === implementer.parent && child.role === "reviewer");
    const implementers = children.filter(child => child.parent === implementer.parent && child.role === "implementer");
    if (implementer.parent && reviewers.length === 1 && implementers.length === 1)
      pairs.push({ implementer: implementer.id, reviewer: reviewers[0].id });
  }
  return pairs;
}

export function layoutTeam(nodes: GraphNode[], edges: GraphEdge[]) {
  const graph = new Graph().setGraph({ rankdir: "LR", ranksep: 64, nodesep: 22, marginx: 16, marginy: 16 })
    .setDefaultEdgeLabel(() => ({}));
  for (const node of nodes) graph.setNode(node.id, { width: node.width, height: node.height });
  for (const edge of edges) {
    if (graph.hasNode(edge.from) && graph.hasNode(edge.to) && edge.from !== edge.to)
      graph.setEdge(edge.from, edge.to);
  }
  layout(graph);
  const positions = new Map(nodes.map(node => {
    const point = graph.node(node.id);
    return [node.id, { left: point.x - node.width / 2, top: point.y - node.height / 2, width: node.width, height: node.height }];
  }));
  return { positions, width: graph.graph().width ?? 0, height: graph.graph().height ?? 0 };
}
