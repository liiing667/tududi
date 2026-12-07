const fs = require('fs');
const path = require('path');
const {
    JsonReceiptStore,
} = require('../../backend/modules/caldav/sync/json-receipt-store');
const { createInitialStoreData } = require('./scenario');

class DemoCalendarStore {
    constructor(stateFile) {
        this.stateFile = path.resolve(stateFile);
        this.data = this.#loadOrSeed();
        this.receiptStore = new JsonReceiptStore(
            path.join(path.dirname(this.stateFile), 'receipts.json')
        );
        // Keep receipt documents in both the demo state and the dedicated store.
        // The dedicated JSON store is the restartable checkpoint index used by CLI.
        for (const receipt of this.receiptStore.list()) {
            this.data.receipts[receipt.id] = receipt;
        }
    }

    #loadOrSeed() {
        try {
            return JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
            const seed = createInitialStoreData();
            this.#write(seed);
            return seed;
        }
    }

    #write(data) {
        fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
        const tmp = `${this.stateFile}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
        fs.renameSync(tmp, this.stateFile);
    }

    save() {
        this.#write(this.data);
        return this;
    }

    appendAudit(event, message, details = {}) {
        this.data.audit.push({
            at: new Date().toISOString(),
            event,
            message,
            ...details,
        });
        this.save();
    }

    getCursor() {
        return { ...this.data.cursor };
    }

    commitCursor(token) {
        this.data.cursor.activeSyncToken = token;
        this.data.cursor.lastCommittedSyncToken = token;
        this.data.cursor.updatedAt = new Date().toISOString();
        this.save();
    }

    getTaskByUid(uid) {
        return this.data.tasks[uid] || null;
    }

    getTaskByHref(href) {
        const normalized = String(href || '').replace(/^\/+/, '');
        return (
            Object.values(this.data.tasks).find((task) => {
                const taskHref = String(task.remoteHref || '').replace(
                    /^\/+/,
                    ''
                );
                return (
                    taskHref === normalized ||
                    task.uid ===
                        normalized
                            .split('/')
                            .pop()
                            ?.replace(/\.ics$/i, '')
                );
            }) || null
        );
    }

    getSyncState(uid) {
        return this.data.syncStates[uid] || null;
    }

    upsertTask(task, { etag, href, syncStatus = 'synced' } = {}) {
        const existing = this.data.tasks[task.uid];
        const now = new Date().toISOString();
        const record = {
            ...(existing || { id: Object.keys(this.data.tasks).length + 100 }),
            ...task,
            updatedAt: now,
            createdAt: existing?.createdAt || now,
            remoteHref: href || task.remoteHref || existing?.remoteHref || null,
            etag: etag || task.etag || existing?.etag || null,
        };
        this.data.tasks[task.uid] = record;
        this.data.syncStates[task.uid] = {
            uid: task.uid,
            taskId: record.id,
            calendarId: this.data.calendar.id,
            etag: etag
                ? `"${etag}"`
                : this.data.syncStates[task.uid]?.etag || null,
            remoteHref: record.remoteHref,
            lastSyncedAt: now,
            syncStatus,
        };
        this.save();
        return record;
    }

    deleteTask(uid) {
        const task = this.data.tasks[uid];
        delete this.data.tasks[uid];
        delete this.data.syncStates[uid];
        this.save();
        return task || null;
    }

    preserveLocalForRemoteDeletion(
        uid,
        { decision, confirmationId, planHash }
    ) {
        const task = this.data.tasks[uid];
        if (!task) {
            const error = new Error(
                `Cannot preserve missing local task ${uid}`
            );
            error.code = 'TASK_NOT_FOUND';
            throw error;
        }
        const now = new Date().toISOString();
        task.conflictDecision = decision;
        task.conflictConfirmationId = confirmationId;
        task.conflictPlanHash = planHash;
        task.updatedAt = now;
        // The remote resource is gone.  Forget its href/etag and mark the local
        // version pending so the push phase can recreate it with the local edit.
        task.remoteHref = null;
        task.etag = null;
        this.data.syncStates[uid] = {
            uid,
            taskId: task.id,
            calendarId: this.data.calendar.id,
            etag: null,
            remoteHref: null,
            lastSyncedAt: null,
            syncStatus: 'pending_push',
            conflictDecision: decision,
            confirmationId,
            planHash,
        };
        this.save();
        return task;
    }

    saveReceipt(receipt) {
        this.data.receipts[receipt.id] = receipt;
        this.receiptStore.put(receipt);
        this.save();
        return receipt;
    }

    getReceipt(id) {
        return this.receiptStore.get(id);
    }

    latestReceipt() {
        return this.receiptStore.latest();
    }

    snapshotForClient() {
        return {
            calendar: this.data.calendar,
            cursor: this.getCursor(),
            tasks: Object.values(this.data.tasks).map((task) => ({
                id: task.id,
                uid: task.uid,
                name: task.name,
                status: task.status,
                priority: task.priority,
                due_date: task.due_date,
                updatedAt: task.updatedAt,
                remoteHref: task.remoteHref,
                etag: task.etag,
                conflictDecision: task.conflictDecision || null,
            })),
            syncStates: Object.values(this.data.syncStates),
            receiptCount: this.receiptStore.list().length,
            audit: this.data.audit,
        };
    }
}

module.exports = { DemoCalendarStore };
