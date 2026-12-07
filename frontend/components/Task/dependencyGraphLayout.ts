import type {
    DependencyGraphEdge,
    DependencyGraphNode,
} from '../../entities/Task';

export const NODE_WIDTH = 232;
export const NODE_HEIGHT = 58;
export const NODE_GAP_X = 28;
export const LAYER_GAP_Y = 58;
export const GRAPH_PADDING = 24;

export interface PositionedDependencyNode extends DependencyGraphNode {
    x: number;
    y: number;
    layer: number;
    cycle: boolean;
}

export interface PositionedDependencyEdge extends DependencyGraphEdge {
    d: string;
    cycle: boolean;
}

export interface DependencyGraphLayout {
    width: number;
    height: number;
    layers: number;
    nodes: PositionedDependencyNode[];
    edges: PositionedDependencyEdge[];
}

/**
 * Layered top-to-bottom layout for blocking edges (blocker -> blocked task).
 * Long chains get one node per layer and therefore keep every edge visible;
 * diamonds place siblings in the same layer. Cycles are laid out with the
 * remaining nodes and highlighted by the caller.
 */
export function layoutDependencyGraph(
    nodes: DependencyGraphNode[],
    edges: DependencyGraphEdge[],
    cycleNodeIdsOrUids: Array<number | string> = []
): DependencyGraphLayout {
    const cycleKeys = new Set(cycleNodeIdsOrUids.map(String));
    const outgoing = new Map<string, string[]>();
    const indegree = new Map<string, number>();

    nodes.forEach((node) => {
        outgoing.set(node.uid, []);
        indegree.set(node.uid, 0);
    });

    edges.forEach((edge) => {
        if (!outgoing.has(edge.from_uid) || !outgoing.has(edge.to_uid)) return;
        outgoing.get(edge.from_uid)?.push(edge.to_uid);
        indegree.set(
            edge.to_uid,
            (indegree.get(edge.to_uid) || 0) + 1
        );
    });

    const layer = new Map<string, number>();
    const queue: string[] = [];
    indegree.forEach((degree, uid) => {
        if (degree === 0) {
            layer.set(uid, 0);
            queue.push(uid);
        }
    });

    let head = 0;
    while (head < queue.length) {
        const current = queue[head++];
        const currentLayer = layer.get(current) || 0;
        for (const next of outgoing.get(current) || []) {
            layer.set(next, Math.max(layer.get(next) || 0, currentLayer + 1));
            const nextDegree = (indegree.get(next) || 1) - 1;
            indegree.set(next, nextDegree);
            if (nextDegree === 0) queue.push(next);
        }
    }

    // Nodes in a pre-existing cycle never reach indegree zero. Give them a
    // deterministic layer rather than dropping them from the graph.
    nodes.forEach((node) => {
        if (!layer.has(node.uid)) layer.set(node.uid, 0);
    });

    const byLayer = new Map<number, DependencyGraphNode[]>();
    nodes.forEach((node) => {
        const nodeLayer = layer.get(node.uid) || 0;
        const group = byLayer.get(nodeLayer) || [];
        group.push(node);
        byLayer.set(nodeLayer, group);
    });

    const positions = new Map<string, { x: number; y: number }>();
    let maxColumns = 1;
    let maxLayer = 0;
    byLayer.forEach((group, nodeLayer) => {
        group.sort((a, b) => a.name.localeCompare(b.name));
        maxColumns = Math.max(maxColumns, group.length);
        maxLayer = Math.max(maxLayer, nodeLayer);
        group.forEach((node, index) => {
            positions.set(node.uid, {
                x: GRAPH_PADDING + index * (NODE_WIDTH + NODE_GAP_X),
                y: GRAPH_PADDING + nodeLayer * (NODE_HEIGHT + LAYER_GAP_Y),
            });
        });
    });

    const width =
        GRAPH_PADDING * 2 +
        maxColumns * NODE_WIDTH +
        (maxColumns - 1) * NODE_GAP_X;
    const height =
        GRAPH_PADDING * 2 +
        (maxLayer + 1) * NODE_HEIGHT +
        maxLayer * LAYER_GAP_Y;

    const positionedNodes: PositionedDependencyNode[] = nodes.map((node) => {
        const position = positions.get(node.uid) || {
            x: GRAPH_PADDING,
            y: GRAPH_PADDING,
        };
        return {
            ...node,
            ...position,
            layer: layer.get(node.uid) || 0,
            cycle:
                cycleKeys.has(node.uid) ||
                (node.id !== undefined && cycleKeys.has(String(node.id))),
        };
    });

    const positionedEdges: PositionedDependencyEdge[] = edges
        .map((edge) => {
            const from = positions.get(edge.from_uid);
            const to = positions.get(edge.to_uid);
            if (!from || !to) return null;
            const x1 = from.x + NODE_WIDTH / 2;
            const y1 = from.y + NODE_HEIGHT;
            const x2 = to.x + NODE_WIDTH / 2;
            const y2 = to.y;
            const midY = (y1 + y2) / 2;
            const cycle =
                cycleKeys.has(edge.from_uid) && cycleKeys.has(edge.to_uid);
            return {
                ...edge,
                cycle,
                d: `M ${x1} ${y1 + 2} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2 - 2}`,
            };
        })
        .filter((edge): edge is PositionedDependencyEdge => edge !== null);

    return {
        width,
        height,
        layers: maxLayer + 1,
        nodes: positionedNodes,
        edges: positionedEdges,
    };
}
