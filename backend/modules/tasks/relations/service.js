const { Op } = require('sequelize');
const { Task, TaskRelation, sequelize } = require('../../../models');
const permissionsService = require('../../../services/permissionsService');
const { logEvent } = require('../taskEventService');
const { logError } = require('../../../services/logService');
const {
    buildBlockGraph,
    findClosingCycle,
    connectedComponentIds,
    findFirstCycle,
} = require('./graph');

const { ACCESS } = permissionsService;

const INPUT_TYPES = [
    'blocks',
    'blocked_by',
    'related_to',
    'duplicates',
    'duplicated_by',
];

const INVERSE_TYPE = {
    blocks: 'blocked_by',
    blocked_by: 'blocks',
    related_to: 'related_to',
    duplicates: 'duplicated_by',
    duplicated_by: 'duplicates',
};

const RESOLVED_STATUSES = [
    Task.STATUS.DONE,
    Task.STATUS.ARCHIVED,
    Task.STATUS.CANCELLED,
];

class RelationError extends Error {
    constructor(status, message, details = {}) {
        super(message);
        this.status = status;
        this.details = details;
    }
}

// Where-fragment for "has (or has no) open blocker", shared by the REST list
// filter and the MCP list_tasks tool.
function blockedCondition(wantBlocked) {
    const openBlockedIds = sequelize.literal(
        `(SELECT tr.target_task_id FROM task_relations tr
          INNER JOIN tasks blocker ON blocker.id = tr.source_task_id
          WHERE tr.relation_type = 'blocks'
          AND blocker.status NOT IN (${RESOLVED_STATUSES.join(', ')}))`
    );
    return { id: { [wantBlocked ? Op.in : Op.notIn]: openBlockedIds } };
}

async function getBlockedCountMap(taskIds) {
    const ids = [...new Set((taskIds || []).filter(Boolean))];
    if (ids.length === 0) return {};

    const rows = await TaskRelation.findAll({
        where: { relation_type: 'blocks', target_task_id: { [Op.in]: ids } },
        attributes: ['target_task_id'],
        include: [
            {
                model: Task,
                as: 'SourceTask',
                attributes: [],
                where: { status: { [Op.notIn]: RESOLVED_STATUSES } },
                required: true,
            },
        ],
        raw: true,
    });

    const counts = {};
    rows.forEach((row) => {
        counts[row.target_task_id] = (counts[row.target_task_id] || 0) + 1;
    });
    return counts;
}

// "blocks" links where both tasks are in the given set, as uid pairs. The
// project timeline draws these as arrows.
async function getBlockLinks(tasks) {
    const uidById = new Map((tasks || []).map((task) => [task.id, task.uid]));
    if (uidById.size === 0) return [];

    const ids = [...uidById.keys()];
    const rows = await TaskRelation.findAll({
        where: {
            relation_type: 'blocks',
            source_task_id: { [Op.in]: ids },
            target_task_id: { [Op.in]: ids },
        },
        attributes: ['source_task_id', 'target_task_id'],
        raw: true,
    });
    return rows.map((row) => ({
        from_uid: uidById.get(row.source_task_id),
        to_uid: uidById.get(row.target_task_id),
    }));
}

function toView(relation, taskId, otherTask) {
    const isSource = relation.source_task_id === taskId;
    return {
        uid: relation.uid,
        type: isSource
            ? relation.relation_type
            : INVERSE_TYPE[relation.relation_type],
        task: {
            uid: otherTask.uid,
            name: otherTask.name,
            status: otherTask.status,
        },
    };
}

async function listRelationBundle(task, viewerId) {
    const rows = await TaskRelation.findAll({
        where: {
            [Op.or]: [{ source_task_id: task.id }, { target_task_id: task.id }],
        },
        include: [
            {
                model: Task,
                as: 'SourceTask',
                attributes: ['id', 'uid', 'name', 'status'],
            },
            {
                model: Task,
                as: 'TargetTask',
                attributes: ['id', 'uid', 'name', 'status'],
            },
        ],
        order: [['id', 'ASC']],
    });

    const views = [];
    const hiddenRelations = [];
    for (const relation of rows) {
        const other =
            relation.source_task_id === task.id
                ? relation.TargetTask
                : relation.SourceTask;
        if (!other) continue;
        const viewType =
            relation.source_task_id === task.id
                ? relation.relation_type
                : INVERSE_TYPE[relation.relation_type];

        // A relation to a task the viewer cannot read is left out, so a
        // link never reveals the name or status of a hidden task.
        const access = await permissionsService.getAccess(
            viewerId,
            'task',
            other.uid
        );

        // The relation row itself is incident to the task the caller is
        // allowed to edit. Keep its stable UID so the original task detail
        // can still remove the link after access to the other endpoint is
        // revoked; no identity of the hidden task is returned.
        if (access === ACCESS.NONE) {
            hiddenRelations.push({
                uid: relation.uid,
                type: viewType,
                relation_type: relation.relation_type,
                direction:
                    relation.source_task_id === task.id
                        ? 'outgoing'
                        : 'incoming',
                hidden: true,
            });
            continue;
        }

        views.push(toView(relation, task.id, other));
    }

    return { relations: views, hidden_relations: hiddenRelations };
}

async function listRelations(task, viewerId) {
    const bundle = await listRelationBundle(task, viewerId);
    return bundle.relations;
}

async function getOpenBlockers(task, viewerId) {
    const views = await listRelations(task, viewerId);
    return views
        .filter(
            (v) =>
                v.type === 'blocked_by' &&
                !RESOLVED_STATUSES.includes(v.task.status)
        )
        .map((v) => v.task);
}

async function loadBlockEdges(options = {}) {
    return TaskRelation.findAll({
        where: { relation_type: 'blocks' },
        attributes: ['uid', 'source_task_id', 'target_task_id'],
        raw: true,
        ...options,
    });
}

async function getBlockGraph() {
    const edges = await loadBlockEdges();
    return buildBlockGraph(edges);
}

async function findBlockCyclePlan(sourceId, targetId) {
    const { adjacency } = await getBlockGraph();
    return findClosingCycle(adjacency, sourceId, targetId);
}

async function wouldCreateBlockCycle(sourceId, targetId) {
    return Boolean(await findBlockCyclePlan(sourceId, targetId));
}

async function mapGraphNodesByIds(ids, viewerId) {
    const uniqueIds = [...new Set(ids.filter(Boolean))];
    if (uniqueIds.length === 0) return new Map();
    const tasks = await Task.findAll({
        where: { id: { [Op.in]: uniqueIds } },
        attributes: ['id', 'uid', 'name', 'status'],
        raw: true,
    });
    const nodesById = new Map();
    for (const taskRow of tasks) {
        let accessible = true;
        if (viewerId !== undefined && viewerId !== null) {
            const access = await permissionsService.getAccess(
                viewerId,
                'task',
                taskRow.uid
            );
            accessible = access !== ACCESS.NONE;
        }
        nodesById.set(taskRow.id, { ...taskRow, accessible });
    }
    return nodesById;
}

async function safeCyclePath(cycleNodeIds, viewerId) {
    const nodesById = await mapGraphNodesByIds(cycleNodeIds, viewerId);
    return cycleNodeIds.map((id) => {
        const node = nodesById.get(id);
        if (!node || !node.accessible) {
            return { id, accessible: false };
        }
        return {
            id: node.id,
            uid: node.uid,
            name: node.name,
            status: node.status,
            accessible: true,
        };
    });
}

async function getDependencyGraph(task, viewerId) {
    const edges = await loadBlockEdges();
    const { adjacency } = buildBlockGraph(edges);
    const componentIds = connectedComponentIds(adjacency, task.id);
    const nodesById = await mapGraphNodesByIds(componentIds, viewerId);
    const blockedCountMap = await getBlockedCountMap(componentIds);

    const nodes = [];
    let hiddenNodeCount = 0;

    for (const id of componentIds) {
        const row = nodesById.get(id);
        if (!row) continue;
        if (!row.accessible) {
            hiddenNodeCount += 1;
            continue;
        }
        const blockedByCount = blockedCountMap[id] || 0;
        const resolved = RESOLVED_STATUSES.includes(row.status);
        const node = {
            id: row.id,
            uid: row.uid,
            name: row.name,
            status: row.status,
            blocked_by_count: blockedByCount,
            is_blocked: blockedByCount > 0,
            is_resolved: resolved,
            executable: !resolved && blockedByCount === 0,
        };
        nodes.push(node);
    }

    const graphEdges = [];
    const hiddenRelations = [];
    for (const edge of edges) {
        const source = nodesById.get(edge.source_task_id);
        const target = nodesById.get(edge.target_task_id);
        const sourceVisible = source?.accessible;
        const targetVisible = target?.accessible;

        if (sourceVisible && targetVisible) {
            graphEdges.push({
                uid: edge.uid,
                from_uid: source.uid,
                to_uid: target.uid,
            });
            continue;
        }

        // Only direct incident links can be addressed through this task's
        // relation DELETE route. Expose their stable relation UID without
        // exposing the inaccessible endpoint identity.
        if (
            edge.source_task_id === task.id ||
            edge.target_task_id === task.id
        ) {
            const viewType =
                edge.source_task_id === task.id
                    ? 'blocks'
                    : INVERSE_TYPE.blocks;
            hiddenRelations.push({
                uid: edge.uid,
                type: viewType,
                relation_type: 'blocks',
                direction:
                    edge.source_task_id === task.id
                        ? 'outgoing'
                        : 'incoming',
                hidden: true,
            });
        }
    }

    const componentSet = new Set(componentIds);
    const componentAdjacency = new Map();
    for (const [sourceId, targets] of adjacency) {
        if (!componentSet.has(sourceId)) continue;
        componentAdjacency.set(
            sourceId,
            targets.filter((targetId) => componentSet.has(targetId))
        );
    }
    const cycleIds = findFirstCycle(componentAdjacency);
    const cycle = cycleIds
        ? {
              detected: true,
              node_ids: cycleIds,
              nodes: await safeCyclePath(cycleIds, viewerId),
          }
        : { detected: false, node_ids: [], nodes: [] };

    return {
        focal_uid: task.uid,
        nodes,
        edges: graphEdges,
        hidden_relations: hiddenRelations,
        cycle,
        summary: {
            node_count: nodes.length,
            edge_count: graphEdges.length,
            component_node_count: componentIds.length,
            hidden_node_count: hiddenNodeCount,
            hidden_relation_count: hiddenRelations.length,
            cycle_detected: cycle.detected,
            truncated: false,
            depth_limit: null,
        },
    };
}

function normalize(sourceTask, targetTask, type) {
    if (type === 'blocked_by') {
        return { source: targetTask, target: sourceTask, type: 'blocks' };
    }
    if (type === 'duplicated_by') {
        return { source: targetTask, target: sourceTask, type: 'duplicates' };
    }
    if (type === 'related_to' && sourceTask.id > targetTask.id) {
        return { source: targetTask, target: sourceTask, type };
    }
    return { source: sourceTask, target: targetTask, type };
}

async function logRelationEvent(eventType, userId, entries) {
    for (const { task, relationType, otherUid } of entries) {
        const value = { relationType, task: otherUid };
        try {
            await logEvent({
                taskId: task.id,
                userId,
                eventType,
                newValue: eventType === 'relation_added' ? value : null,
                oldValue: eventType === 'relation_removed' ? value : null,
                metadata: { action: eventType },
            });
        } catch (error) {
            logError('Failed to log relation event:', error);
        }
    }
}

async function resolveRelationEndpoint({ task, targetUid, type, userId }) {
    if (!INPUT_TYPES.includes(type)) {
        throw new RelationError(400, 'Invalid relation type.');
    }
    if (!targetUid || typeof targetUid !== 'string') {
        throw new RelationError(400, 'target_uid is required.');
    }
    if (targetUid === task.uid) {
        throw new RelationError(400, 'A task cannot be related to itself.');
    }

    const targetTask = await Task.findOne({ where: { uid: targetUid } });
    if (!targetTask) {
        throw new RelationError(404, 'Target task not found.');
    }

    // Linking changes what both owners see, so the caller needs write
    // access to both endpoints. A task that is invisible to them reads as
    // not found.
    const targetAccess = await permissionsService.getAccess(
        userId,
        'task',
        targetTask.uid
    );
    if (targetAccess === ACCESS.NONE) {
        throw new RelationError(404, 'Target task not found.');
    }
    if (targetAccess === ACCESS.RO) {
        throw new RelationError(
            403,
            'You need edit access to the target task.'
        );
    }

    const {
        source,
        target,
        type: storedType,
    } = normalize(task, targetTask, type);

    return {
        targetTask,
        targetAccess,
        source,
        target,
        storedType,
        requestedType: type,
    };
}

async function previewRelation({ task, targetUid, type, userId }) {
    const endpoint = await resolveRelationEndpoint({
        task,
        targetUid,
        type,
        userId,
    });
    const { source, target, storedType } = endpoint;

    const reverse = await TaskRelation.findOne({
        where: {
            source_task_id: target.id,
            target_task_id: source.id,
            relation_type: storedType,
        },
    });
    const existing = await TaskRelation.findOne({
        where: {
            source_task_id: source.id,
            target_task_id: target.id,
            relation_type: storedType,
        },
    });
    const conflict = existing
        ? 'exists'
        : reverse && storedType !== 'related_to'
          ? 'reverse_exists'
          : null;

    const cyclePlan =
        storedType === 'blocks'
            ? await findBlockCyclePlan(source.id, target.id)
            : null;
    const cycleNodes = cyclePlan
        ? await safeCyclePath(cyclePlan.cycle_node_ids, userId)
        : [];

    const currentCounts = await getBlockedCountMap([target.id]);
    const beforeCount = currentCounts[target.id] || 0;
    const sourceResolved = RESOLVED_STATUSES.includes(source.status);
    const afterCount =
        storedType === 'blocks' && !sourceResolved
            ? beforeCount + 1
            : beforeCount;

    return {
        valid: !conflict && !cyclePlan,
        conflict,
        would_create_cycle: Boolean(cyclePlan),
        relation: {
            requested_type: type,
            stored_type: storedType,
            from_uid: source.uid,
            to_uid: target.uid,
        },
        cycle: cyclePlan
            ? {
                  detected: true,
                  path: cycleNodes,
                  existing_edge_count: cyclePlan.existing_edge_count,
                  cycle_edge_count: cyclePlan.cycle_edge_count,
                  truncated: false,
              }
            : { detected: false, path: [], truncated: false },
        impact: {
            target: {
                uid: target.uid,
                name: target.name,
                status: target.status,
                blocked_by_count_before: beforeCount,
                blocked_by_count_after: afterCount,
                is_blocked_before: beforeCount > 0,
                is_blocked_after: afterCount > 0,
            },
            source: {
                uid: source.uid,
                name: source.name,
                status: source.status,
                is_resolved: sourceResolved,
            },
        },
        permissions: {
            focal_task_access: ACCESS.RW,
            target_task_access: endpoint.targetAccess,
            reevaluated_at: new Date().toISOString(),
        },
    };
}

async function createRelation({ task, targetUid, type, userId }) {
    const endpoint = await resolveRelationEndpoint({
        task,
        targetUid,
        type,
        userId,
    });
    const { targetTask, source, target, storedType } = endpoint;

    // Serialize the check-then-insert critical section. Two concurrent
    // complementary links can otherwise both observe an acyclic graph and
    // insert a two-node cycle. The lock is transaction-scoped and only
    // guards relation mutations in this module.
    const transaction = await sequelize.transaction();
    let relation;
    try {
        await sequelize.query('SELECT pg_advisory_xact_lock(872345678)', {
            transaction,
        });

        const reverse = await TaskRelation.findOne({
            where: {
                source_task_id: target.id,
                target_task_id: source.id,
                relation_type: storedType,
            },
            transaction,
        });
        if (reverse && storedType !== 'related_to') {
            throw new RelationError(
                409,
                storedType === 'blocks'
                    ? 'These tasks already block each other.'
                    : 'The reverse relation already exists.'
            );
        }

        let cyclePlan = null;
        if (storedType === 'blocks') {
            const edges = await loadBlockEdges({ transaction });
            const { adjacency } = buildBlockGraph(edges);
            cyclePlan = findClosingCycle(adjacency, source.id, target.id);
        }
        if (cyclePlan) {
            throw new RelationError(
                409,
                'This would create a circular blocking chain.',
                {
                    code: 'CIRCULAR_BLOCK_CHAIN',
                    cycle_edge_count: cyclePlan.cycle_edge_count,
                    cycle_node_ids: cyclePlan.cycle_node_ids,
                }
            );
        }

        const existing = await TaskRelation.findOne({
            where: {
                source_task_id: source.id,
                target_task_id: target.id,
                relation_type: storedType,
            },
            transaction,
        });
        if (existing) {
            throw new RelationError(409, 'This relation already exists.');
        }

        relation = await TaskRelation.create(
            {
                source_task_id: source.id,
                target_task_id: target.id,
                relation_type: storedType,
                created_by_user_id: userId,
            },
            { transaction }
        );
        await transaction.commit();
    } catch (error) {
        await transaction.rollback();
        throw error;
    }

    await logRelationEvent('relation_added', userId, [
        { task, relationType: type, otherUid: targetTask.uid },
        {
            task: targetTask,
            relationType: INVERSE_TYPE[type],
            otherUid: task.uid,
        },
    ]);

    return toView(relation, task.id, targetTask);
}

async function deleteRelation({ task, relationUid, userId }) {
    const relation = await TaskRelation.findOne({
        where: {
            uid: relationUid,
            [Op.or]: [{ source_task_id: task.id }, { target_task_id: task.id }],
        },
    });
    if (!relation) {
        throw new RelationError(404, 'Relation not found.');
    }

    const otherId =
        relation.source_task_id === task.id
            ? relation.target_task_id
            : relation.source_task_id;
    const otherTask = await Task.findOne({
        where: { id: otherId },
        attributes: ['id', 'uid'],
    });

    await relation.destroy();

    if (otherTask) {
        const viewType =
            relation.source_task_id === task.id
                ? relation.relation_type
                : INVERSE_TYPE[relation.relation_type];
        await logRelationEvent('relation_removed', userId, [
            { task, relationType: viewType, otherUid: otherTask.uid },
            {
                task: otherTask,
                relationType: INVERSE_TYPE[viewType],
                otherUid: task.uid,
            },
        ]);
    }
}

module.exports = {
    getBlockLinks,
    RelationError,
    RESOLVED_STATUSES,
    INPUT_TYPES,
    getBlockedCountMap,
    blockedCondition,
    listRelations,
    listRelationBundle,
    previewRelation,
    getDependencyGraph,
    findBlockCyclePlan,
    wouldCreateBlockCycle,
    getOpenBlockers,
    createRelation,
    deleteRelation,
};
