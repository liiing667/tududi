const express = require('express');
const { Task } = require('../../../models');
const { numericIdParam } = require('../../../middleware/numericIdParam');
const { getAuthenticatedUserId } = require('../../../utils/request-utils');
const { logError } = require('../../../services/logService');
const {
    requireTaskReadAccess,
    requireTaskWriteAccess,
} = require('../middleware/access');
const service = require('./service');

const router = express.Router();

router.param('uid', numericIdParam('task', Task));

const loadTask = async (req, res) => {
    const task = await Task.findOne({ where: { uid: req.params.uid } });
    if (!task) {
        res.status(404).json({ error: 'Task not found.' });
        return null;
    }
    return task;
};

const handleError = (res, error, message) => {
    if (error instanceof service.RelationError) {
        return res
            .status(error.status)
            .json({ error: error.message, ...(error.details || {}) });
    }
    logError(message, error);
    return res.status(500).json({ error: 'Internal server error' });
};

// GET /api/task/:uid/relations
router.get('/task/:uid/relations', requireTaskReadAccess, async (req, res) => {
    try {
        const task = await loadTask(req, res);
        if (!task) return;
        const bundle = await service.listRelationBundle(
            task,
            getAuthenticatedUserId(req)
        );
        res.json(bundle);
    } catch (error) {
        handleError(res, error, 'Error listing task relations:');
    }
});

// GET /api/task/:uid/dependency-graph
router.get(
    '/task/:uid/dependency-graph',
    requireTaskReadAccess,
    async (req, res) => {
        try {
            const task = await loadTask(req, res);
            if (!task) return;
            const graph = await service.getDependencyGraph(
                task,
                getAuthenticatedUserId(req)
            );
            res.json(graph);
        } catch (error) {
            handleError(res, error, 'Error loading dependency graph:');
        }
    }
);

// POST /api/task/:uid/relations/preview
router.post(
    '/task/:uid/relations/preview',
    requireTaskWriteAccess,
    async (req, res) => {
        try {
            const task = await loadTask(req, res);
            if (!task) return;
            const preview = await service.previewRelation({
                task,
                targetUid: req.body?.target_uid,
                type: req.body?.type,
                userId: getAuthenticatedUserId(req),
            });
            res.json(preview);
        } catch (error) {
            handleError(res, error, 'Error previewing task relation:');
        }
    }
);

// POST /api/task/:uid/relations  { target_uid, type }
router.post(
    '/task/:uid/relations',
    requireTaskWriteAccess,
    async (req, res) => {
        try {
            const task = await loadTask(req, res);
            if (!task) return;
            const relation = await service.createRelation({
                task,
                targetUid: req.body?.target_uid,
                type: req.body?.type,
                userId: getAuthenticatedUserId(req),
            });
            res.status(201).json(relation);
        } catch (error) {
            handleError(res, error, 'Error creating task relation:');
        }
    }
);

// DELETE /api/task/:uid/relations/:relationUid
router.delete(
    '/task/:uid/relations/:relationUid',
    requireTaskWriteAccess,
    async (req, res) => {
        try {
            const task = await loadTask(req, res);
            if (!task) return;
            await service.deleteRelation({
                task,
                relationUid: req.params.relationUid,
                userId: getAuthenticatedUserId(req),
            });
            res.status(204).send();
        } catch (error) {
            handleError(res, error, 'Error deleting task relation:');
        }
    }
);

module.exports = router;
