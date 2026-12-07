const { parseVtodoLite } = require('./scenario');

function taskFromParsed(parsed) {
    return {
        uid: parsed.uid,
        name: parsed.name,
        note: parsed.note,
        status:
            parsed.status === 'COMPLETED'
                ? 2
                : parsed.status === 'IN-PROCESS'
                  ? 1
                  : 0,
        priority: parsed.priority,
        due_date: parsed.dueRaw
            ? new Date(
                  `${parsed.dueRaw.replace(
                      /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z?$/,
                      '$1-$2-$3T$4:$5:$6Z'
                  )}`
              ).toISOString()
            : null,
    };
}

class DemoMergeAdapter {
    constructor(store) {
        this.store = store;
    }

    async applyAction(action, { receipt, dryRun } = {}) {
        switch (action.type) {
            case 'upsert_remote_change': {
                const parsed =
                    action.change?.task ||
                    parseVtodoLite(action.change?.task?.raw || '');
                const task = taskFromParsed(parsed);
                if (dryRun) {
                    return {
                        dryRun: true,
                        would: 'upsert',
                        uid: task.uid,
                        name: task.name,
                        href: action.href,
                    };
                }
                const saved = this.store.upsertTask(task, {
                    etag: action.etag || action.change?.etag,
                    href: action.href || action.change?.href,
                });
                this.store.appendAudit(
                    'merge_upsert',
                    `Applied remote item ${task.uid}`,
                    {
                        receiptId: receipt?.id,
                        itemId: action.itemId,
                    }
                );
                return { taskId: saved.id, uid: saved.uid, name: saved.name };
            }

            case 'repair_and_upsert': {
                const parsed = parseVtodoLite(action.repair.rawCalendarData);
                const task = taskFromParsed(parsed);
                if (dryRun) {
                    return {
                        dryRun: true,
                        would: 'repair_and_upsert',
                        uid: task.uid,
                        name: task.name,
                    };
                }
                const saved = this.store.upsertTask(task, {
                    etag: action.etag,
                    href: action.href,
                });
                this.store.appendAudit(
                    'merge_repaired_upsert',
                    `Applied preview-corrected item ${task.uid}`,
                    {
                        receiptId: receipt?.id,
                        itemId: action.itemId,
                        repairChanges: action.repair.changes || null,
                    }
                );
                return {
                    taskId: saved.id,
                    uid: saved.uid,
                    name: saved.name,
                    repaired: true,
                };
            }

            case 'delete_remote_change': {
                const uid =
                    action.uid || this.store.getTaskByHref(action.href)?.uid;
                if (!uid) {
                    return {
                        dryRun: Boolean(dryRun),
                        would: 'delete_missing',
                        href: action.href,
                    };
                }
                if (dryRun) {
                    return { dryRun: true, would: 'delete', uid };
                }
                const deleted = this.store.deleteTask(uid);
                this.store.appendAudit(
                    'merge_delete',
                    `Deleted ${uid} after remote 404`,
                    {
                        receiptId: receipt?.id,
                        itemId: action.itemId,
                        href: action.href,
                    }
                );
                return { deletedUid: uid, existed: Boolean(deleted) };
            }

            case 'keep_local_after_remote_delete': {
                const uid = action.uid;
                if (dryRun) {
                    return {
                        dryRun: true,
                        would: 'keep_local',
                        uid,
                        decision: action.decision,
                    };
                }
                const task = this.store.preserveLocalForRemoteDeletion(uid, {
                    decision: action.decision,
                    confirmationId: receipt?.confirmation?.id,
                    planHash: receipt?.confirmation?.planHash,
                });
                this.store.appendAudit(
                    'conflict_keep_local',
                    `Explicit choice kept local modification for ${uid}`,
                    {
                        receiptId: receipt?.id,
                        itemId: action.itemId,
                        decision: action.decision,
                    }
                );
                return {
                    uid,
                    keptLocalVersion: task.name,
                    syncStatus: 'pending_push',
                };
            }

            case 'delete_local_after_remote_delete': {
                const uid = action.uid;
                if (dryRun) {
                    return {
                        dryRun: true,
                        would: 'delete_local',
                        uid,
                        decision: action.decision,
                    };
                }
                const deleted = this.store.deleteTask(uid);
                this.store.appendAudit(
                    'conflict_apply_remote_deletion',
                    `Explicit choice deleted local task ${uid}`,
                    {
                        receiptId: receipt?.id,
                        itemId: action.itemId,
                        decision: action.decision,
                    }
                );
                return { deletedUid: uid, existed: Boolean(deleted) };
            }

            default:
                throw new Error(`Unsupported plan action: ${action.type}`);
        }
    }

    async commitCursor(token, { receipt } = {}) {
        this.store.commitCursor(token);
        this.store.appendAudit(
            'cursor_committed',
            `Committed sync cursor ${token}`,
            {
                receiptId: receipt?.id,
                token,
            }
        );
        return { committed: true, token };
    }

    async saveReceipt(receipt) {
        return this.store.saveReceipt(receipt);
    }
}

module.exports = { DemoMergeAdapter, taskFromParsed };
