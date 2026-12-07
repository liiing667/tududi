const fs = require('fs');
const path = require('path');

/**
 * Tiny durable receipt store for local deployments, tests and the runnable
 * scenario.  The production Sequelize repository uses the same receipt document
 * shape; this class exists so the checkpoint state machine can be exercised
 * without a database and so a crashed CLI/process can resume from disk.
 */
class JsonReceiptStore {
    constructor(filePath) {
        this.filePath = path.resolve(filePath);
        this.receipts = new Map();
        this.load();
    }

    load() {
        let parsed = null;
        try {
            parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
        } catch (error) {
            if (error.code !== 'ENOENT') {
                throw error;
            }
        }

        this.receipts = new Map();
        for (const receipt of parsed?.receipts || []) {
            if (receipt?.id) {
                this.receipts.set(receipt.id, receipt);
            }
        }
        return this;
    }

    list() {
        return Array.from(this.receipts.values()).sort((a, b) =>
            String(a.createdAt).localeCompare(String(b.createdAt))
        );
    }

    get(id) {
        if (!id) {
            return this.latest();
        }
        const receipt = this.receipts.get(id);
        if (!receipt) {
            const error = new Error(`Receipt not found: ${id}`);
            error.code = 'RECEIPT_NOT_FOUND';
            throw error;
        }
        return receipt;
    }

    latest() {
        const receipts = this.list();
        return receipts[receipts.length - 1] || null;
    }

    byCalendar(calendarId) {
        return this.list().filter(
            (receipt) => receipt.calendarId === calendarId
        );
    }

    put(receipt) {
        if (!receipt?.id) {
            throw new Error('Cannot store a receipt without an id');
        }
        this.receipts.set(receipt.id, receipt);
        this.persist();
        return receipt;
    }

    // The checkpoint adapter's saveReceipt hook has the same contract.
    async saveReceipt(receipt) {
        return this.put(receipt);
    }

    persist() {
        fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
        const payload = {
            version: 1,
            updatedAt: new Date().toISOString(),
            receipts: this.list(),
        };
        const temporaryFile = `${this.filePath}.${process.pid}.tmp`;
        fs.writeFileSync(
            temporaryFile,
            JSON.stringify(payload, null, 2),
            'utf8'
        );
        fs.renameSync(temporaryFile, this.filePath);
    }
}

module.exports = { JsonReceiptStore };
