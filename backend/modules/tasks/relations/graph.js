// Dependency-graph traversal helpers.
//
// These functions are deliberately independent of Sequelize so the same
// full-graph algorithm can be unit tested without a database. Traversal is
// iterative and visited-based: a chain with more than 100 edges, or a graph
// with several paths to the same node, is explored completely.

/**
 * Build a directed adjacency map from relation rows. Every endpoint is
 * present as a key, including nodes that only appear as targets.
 *
 * @param {Array<{source_task_id:number,target_task_id:number,relation_type?:string}>} edges
 * @param {{relationType?: string|null}} [options]
 * @returns {{ adjacency: Map<number, number[]>, ids: number[] }}
 */
function buildBlockGraph(edges, options = {}) {
    const relationType = options.relationType === undefined ? 'blocks' : options.relationType;
    const adjacency = new Map();
    const ids = new Set();

    const ensure = (id) => {
        const numericId = Number(id);
        if (!Number.isInteger(numericId)) return null;
        ids.add(numericId);
        if (!adjacency.has(numericId)) adjacency.set(numericId, []);
        return numericId;
    };

    for (const edge of edges || []) {
        if (relationType && edge.relation_type && edge.relation_type !== relationType) {
            continue;
        }
        const sourceId = ensure(edge.source_task_id ?? edge.from_id);
        const targetId = ensure(edge.target_task_id ?? edge.to_id);
        if (sourceId === null || targetId === null) continue;
        const neighbors = adjacency.get(sourceId);
        if (!neighbors.includes(targetId)) neighbors.push(targetId);
    }

    return { adjacency, ids: [...ids] };
}

/**
 * Return one simple path from start to target, or null. BFS parent pointers
 * make the result independent of a particular database query depth.
 */
function findPath(adjacency, start, target) {
    const startId = Number(start);
    const targetId = Number(target);
    if (!Number.isInteger(startId) || !Number.isInteger(targetId)) return null;
    if (startId === targetId) return [startId];

    const parent = new Map([[startId, null]]);
    const queue = [startId];
    let head = 0;

    while (head < queue.length) {
        const current = queue[head++];
        if (current === targetId) break;
        for (const next of adjacency.get(current) || []) {
            if (!parent.has(next)) {
                parent.set(next, current);
                queue.push(next);
            }
        }
    }

    if (!parent.has(targetId)) return null;
    const path = [];
    let current = targetId;
    while (current !== null && current !== undefined) {
        path.push(current);
        current = parent.get(current);
    }
    return path.reverse();
}

/**
 * Plan the cycle created by adding `source -> target`. The new edge closes
 * a loop exactly when target already reaches source through existing block
 * edges. The returned node sequence includes the proposed closing edge by
 * repeating target at the end.
 */
function findClosingCycle(adjacency, sourceId, targetId) {
    const existingPath = findPath(adjacency, targetId, sourceId);
    if (!existingPath) return null;
    return {
        existing_path: existingPath,
        cycle_node_ids: [...existingPath, Number(targetId)],
        existing_edge_count: Math.max(existingPath.length - 1, 0),
        cycle_edge_count: existingPath.length,
    };
}

/**
 * Return the whole weak component containing focus. Dependency chains and
 * diamonds are therefore returned as one graph instead of a depth-limited
 * neighborhood.
 */
function connectedComponentIds(adjacency, focusId) {
    const focus = Number(focusId);
    if (!Number.isInteger(focus)) return [];

    const neighbors = new Map();
    const addUndirected = (from, to) => {
        if (!neighbors.has(from)) neighbors.set(from, []);
        if (!neighbors.get(from).includes(to)) neighbors.get(from).push(to);
    };

    for (const [source, targets] of adjacency) {
        for (const target of targets) {
            addUndirected(source, target);
            addUndirected(target, source);
        }
    }

    const seen = new Set([focus]);
    const queue = [focus];
    let head = 0;
    while (head < queue.length) {
        const current = queue[head++];
        for (const next of neighbors.get(current) || []) {
            if (!seen.has(next)) {
                seen.add(next);
                queue.push(next);
            }
        }
    }
    return [...seen];
}

/**
 * Find one cycle in an existing graph using iterative three-color DFS.
 * Returns the cyclic node sequence with the starting node repeated at the
 * end, or null for a DAG.
 */
function findFirstCycle(adjacency) {
    const color = new Map();

    const visit = (start) => {
        color.set(start, 1);
        const stack = [start];
        const frames = [{ id: start, nextIndex: 0 }];

        while (frames.length > 0) {
            const frame = frames[frames.length - 1];
            const neighbors = adjacency.get(frame.id) || [];

            if (frame.nextIndex < neighbors.length) {
                const next = neighbors[frame.nextIndex++];
                const state = color.get(next) || 0;
                if (state === 0) {
                    color.set(next, 1);
                    stack.push(next);
                    frames.push({ id: next, nextIndex: 0 });
                } else if (state === 1) {
                    const cycleStart = stack.lastIndexOf(next);
                    if (cycleStart >= 0) {
                        return [...stack.slice(cycleStart), next];
                    }
                }
            } else {
                color.set(frame.id, 2);
                stack.pop();
                frames.pop();
            }
        }
        return null;
    };

    for (const id of adjacency.keys()) {
        if ((color.get(id) || 0) === 0) {
            const cycle = visit(id);
            if (cycle) return cycle;
        }
    }
    return null;
}

module.exports = {
    buildBlockGraph,
    findPath,
    findClosingCycle,
    connectedComponentIds,
    findFirstCycle,
};
