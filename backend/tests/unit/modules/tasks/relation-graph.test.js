const {
    buildBlockGraph,
    findPath,
    findClosingCycle,
    connectedComponentIds,
    findFirstCycle,
} = require('../../../../modules/tasks/relations/graph');

describe('task relation graph traversal', () => {
    it('detects closure of a chain longer than the old 100-level cutoff', () => {
        const edgeCount = 105;
        const edges = Array.from({ length: edgeCount }, (_, index) => ({
            source_task_id: index + 1,
            target_task_id: index + 2,
            relation_type: 'blocks',
        }));
        const { adjacency } = buildBlockGraph(edges);

        const plan = findClosingCycle(adjacency, edgeCount + 1, 1);

        expect(plan).not.toBeNull();
        expect(plan.existing_path).toHaveLength(edgeCount + 1);
        expect(plan.existing_edge_count).toBe(edgeCount);
        expect(plan.cycle_edge_count).toBe(edgeCount + 1);
        expect(plan.cycle_node_ids.at(-1)).toBe(1);
        expect(findPath(adjacency, 1, edgeCount + 1)).toHaveLength(
            edgeCount + 1
        );
    });

    it('finds a cycle through a diamond with multiple paths', () => {
        const edges = [
            { source_task_id: 1, target_task_id: 2 },
            { source_task_id: 1, target_task_id: 3 },
            { source_task_id: 2, target_task_id: 4 },
            { source_task_id: 3, target_task_id: 4 },
            { source_task_id: 4, target_task_id: 1 },
        ];
        const { adjacency } = buildBlockGraph(edges);

        const plan = findClosingCycle(adjacency, 4, 1);
        expect(plan).not.toBeNull();
        expect(plan.cycle_edge_count).toBeGreaterThanOrEqual(3);
        expect(findFirstCycle(adjacency)).toContain(1);
    });

    it('returns the full connected component without a depth limit', () => {
        const edges = Array.from({ length: 130 }, (_, index) => ({
            source_task_id: index + 1,
            target_task_id: index + 2,
        }));
        const { adjacency } = buildBlockGraph(edges);

        expect(connectedComponentIds(adjacency, 1)).toHaveLength(131);
        expect(findFirstCycle(adjacency)).toBeNull();
    });

    it('returns no closing plan for a legal forward edge', () => {
        const { adjacency } = buildBlockGraph([
            { source_task_id: 1, target_task_id: 2 },
            { source_task_id: 2, target_task_id: 3 },
        ]);

        expect(findClosingCycle(adjacency, 3, 4)).toBeNull();
        expect(findClosingCycle(adjacency, 1, 3)).toBeNull();
    });
});
