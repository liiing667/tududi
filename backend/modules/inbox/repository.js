'use strict';

const { Op, fn, col, where } = require('sequelize');
const { Area, InboxItem, Project } = require('../../models');
const {
    getAccess,
    ownershipOrPermissionWhere,
} = require('../../services/permissionsService');
const BaseRepository = require('../../shared/database/BaseRepository');

const PUBLIC_ATTRIBUTES = [
    'uid',
    'title',
    'content',
    'status',
    'source',
    'created_at',
    'updated_at',
    'conversion_status',
    'target_type',
    'target_uid',
    'conversion_attempts',
    'last_conversion_error',
    'conversion_history',
];

class InboxRepository extends BaseRepository {
    constructor() {
        super(InboxItem);
    }

    async findAllActive(userId, { limit, offset } = {}) {
        const options = {
            where: {
                user_id: userId,
                status: { [Op.notIn]: ['deleted', 'trashed', 'processed'] },
            },
            order: [['created_at', 'DESC']],
        };

        if (limit !== undefined) {
            options.limit = limit;
            options.offset = offset || 0;
        }

        return this.model.findAll(options);
    }

    async countActive(userId) {
        return this.model.count({
            where: {
                user_id: userId,
                status: { [Op.notIn]: ['deleted', 'trashed', 'processed'] },
            },
            raw: true,
        });
    }

    async findByUid(userId, uid) {
        return this.model.findOne({
            where: {
                uid,
                user_id: userId,
            },
        });
    }

    async createForUser(userId, { content, title, source }) {
        return this.model.create({
            content,
            title,
            source,
            user_id: userId,
        });
    }

    async updateItem(item, data) {
        await item.update(data);
        return item;
    }

    async softDelete(item) {
        await item.update({ status: 'deleted' });
        return item;
    }

    async markProcessed(item) {
        await item.update({ status: 'processed' });
        return item;
    }

    async recordConversionResult(
        item,
        { target = null, move = { moved: [], failed: [] }, error = null } = {}
    ) {
        const failed = move.failed || [];
        const partial = failed.length > 0 || Boolean(error);
        const history = Array.isArray(item.conversion_history)
            ? item.conversion_history
            : [];
        const event = {
            at: new Date().toISOString(),
            attempt: (item.conversion_attempts || 0) + 1,
            target_type: target?.kind || item.target_type || null,
            target_uid: target?.uid || item.target_uid || null,
            moved_count: (move.moved || []).length,
            failed_count: failed.length,
            failed: failed.map(
                ({ uid, original_filename, code, error: message }) => ({
                    uid,
                    original_filename,
                    code,
                    error: message,
                })
            ),
            error: error ? String(error.message || error) : null,
        };

        await item.update({
            conversion_attempts: event.attempt,
            conversion_status: partial ? 'partial' : 'completed',
            target_type: event.target_type,
            target_uid: event.target_uid,
            last_conversion_error: partial
                ? error?.message ||
                  (failed[0]?.error
                      ? `${failed[0].original_filename}: ${failed[0].error}`
                      : 'Attachment move failed')
                : null,
            conversion_history: [...history, event].slice(-20),
            // Only the fully successful path retires the inbox item. A partial
            // move stays in the active list so the remaining files are visible.
            status: partial ? item.status || 'added' : 'processed',
        });
        return item;
    }

    // A project the user owns or has been shared, matched by name the way
    // the +project token matches it (case-insensitive).
    async findAccessibleProjectUidByName(userId, name) {
        const accessWhere = await ownershipOrPermissionWhere('project', userId);
        const project = await Project.findOne({
            where: {
                [Op.and]: [
                    accessWhere,
                    where(fn('lower', col('name')), name.toLowerCase()),
                ],
            },
            attributes: ['uid'],
            raw: true,
        });
        return project ? project.uid : null;
    }

    // An area the user can add tasks to (own or shared read-write), matched
    // by name the way the ~area token matches it (case-insensitive).
    async findWritableAreaByName(userId, name) {
        const accessWhere = await ownershipOrPermissionWhere('area', userId);
        const areas = await Area.findAll({
            where: {
                [Op.and]: [
                    accessWhere,
                    where(fn('lower', col('name')), name.toLowerCase()),
                ],
            },
            attributes: ['uid', 'name'],
            raw: true,
        });
        for (const area of areas) {
            const access = await getAccess(userId, 'area', area.uid);
            if (access === 'rw' || access === 'admin') {
                return { uid: area.uid, name: area.name };
            }
        }
        return null;
    }
}

module.exports = new InboxRepository();
module.exports.PUBLIC_ATTRIBUTES = PUBLIC_ATTRIBUTES;
