import {
    NODE_HEIGHT,
    NODE_WIDTH,
    LAYER_GAP_Y,
    GRAPH_PADDING,
    layoutDependencyGraph,
} from '../dependencyGraphLayout';
import type {
    DependencyGraphEdge,
    DependencyGraphNode,
} from '../../../entities/Task';

describe('dependencyGraphLayout', () => {
    it('lays out a 105-edge chain without dropping or truncating nodes', () => {
        const edgeCount = 105;
        const nodes: DependencyGraphNode[] = Array.from(
            { length: edgeCount + 1 },
            (_, index) => ({
                uid: `chain-${index + 1}`,
                name: `Chain ${index + 1}`,
                status: 0,
                executable: index === edgeCount,
            })
        );
        const edges: DependencyGraphEdge[] = nodes
            .slice(0, -1)
            .map((node, index) => ({
                uid: `edge-${index + 1}`,
                from_uid: node.uid,
                to_uid: nodes[index + 1].uid,
            }));

        const layout = layoutDependencyGraph(nodes, edges);

        expect(layout.nodes).toHaveLength(edgeCount + 1);
        expect(layout.edges).toHaveLength(edgeCount);
        expect(layout.layers).toBe(edgeCount + 1);

        const first = layout.nodes[0];
        const last = layout.nodes[layout.nodes.length - 1];
        expect(first.layer).toBe(0);
        expect(last.layer).toBe(edgeCount);
        expect(last.y - first.y).toBe(
            edgeCount * (NODE_HEIGHT + LAYER_GAP_Y)
        );
        expect(layout.height).toBeGreaterThan(
            edgeCount * (NODE_HEIGHT + LAYER_GAP_Y)
        );
        expect(layout.width).toBe(NODE_WIDTH + GRAPH_PADDING * 2);
        expect(layout.edges[0].d).toContain(`M ${first.x + NODE_WIDTH / 2}`);
        expect(layout.edges[layout.edges.length - 1].d).toContain(
            ` ${last.x + NODE_WIDTH / 2} ${last.y - 2}`
        );
    });

    it('places diamond paths in shared layers and keeps every edge', () => {
        const nodes: DependencyGraphNode[] = [
            { uid: 'root', name: 'Root', status: 0 },
            { uid: 'left', name: 'Left', status: 0 },
            { uid: 'right', name: 'Right', status: 0 },
            { uid: 'finish', name: 'Finish', status: 0 },
        ];
        const edges: DependencyGraphEdge[] = [
            { uid: 'e1', from_uid: 'root', to_uid: 'left' },
            { uid: 'e2', from_uid: 'root', to_uid: 'right' },
            { uid: 'e3', from_uid: 'left', to_uid: 'finish' },
            { uid: 'e4', from_uid: 'right', to_uid: 'finish' },
        ];

        const layout = layoutDependencyGraph(nodes, edges);
        const byUid = new Map(layout.nodes.map((node) => [node.uid, node]));

        expect(layout.edges).toHaveLength(4);
        expect(byUid.get('left')?.layer).toBe(1);
        expect(byUid.get('right')?.layer).toBe(1);
        expect(byUid.get('finish')?.layer).toBe(2);
        expect(byUid.get('left')?.x).not.toBe(byUid.get('right')?.x);
    });

    it('highlights nodes and edges on a supplied cycle', () => {
        const nodes: DependencyGraphNode[] = [
            { uid: 'a', name: 'A', status: 0 },
            { uid: 'b', name: 'B', status: 0 },
        ];
        const edges: DependencyGraphEdge[] = [
            { uid: 'e1', from_uid: 'a', to_uid: 'b' },
            { uid: 'e2', from_uid: 'b', to_uid: 'a' },
        ];

        const layout = layoutDependencyGraph(nodes, edges, ['a', 'b']);
        expect(layout.nodes.every((node) => node.cycle)).toBe(true);
        expect(layout.edges.every((edge) => edge.cycle)).toBe(true);
    });
});
