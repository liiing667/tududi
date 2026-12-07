const OLD_TOKEN = 'cal-sync/old?a=1&b=<reserved>"first-checkpoint"';
const NEXT_TOKEN = 'cal-sync/next?a=2&b=<committed>"receipt-ok"';

const REMOTE_CALENDAR_PATH = '/calendars/demo/tasks/';
const LOCAL_CALENDAR_PATH = '/caldav/demo/tasks/';

const fixedBadVtodo = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Receipt Checkpoint Demo//EN
BEGIN:VTODO
UID:bad-task-001
SUMMARY:Recovered bad task after preview correction
DESCRIPTION:This item was retained as a failed receipt item and repaired from the preview.
STATUS:NEEDS-ACTION
PRIORITY:5
DUE:20261210T090000Z
CREATED:20261208T010000Z
DTSTAMP:20261208T010000Z
END:VTODO
END:VCALENDAR`;

const badVtodo = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Receipt Checkpoint Demo//EN
BEGIN:VTODO
UID:bad-task-001
SUMMARY:Bad task with unparseable due date
DESCRIPTION:The protocol report is valid XML, but this VTODO cannot be explained by the parser.
STATUS:NEEDS-ACTION
PRIORITY:5
DUE:NOT-A-VALID-DATE
CREATED:20261208T010000Z
DTSTAMP:20261208T010000Z
END:VTODO
END:VCALENDAR`;

function vtodo({
    uid,
    summary,
    description,
    status = 'NEEDS-ACTION',
    priority,
    due,
}) {
    const lines = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//Receipt Checkpoint Demo//EN',
        'BEGIN:VTODO',
        `UID:${uid}`,
        `SUMMARY:${summary}`,
    ];
    if (description) lines.push(`DESCRIPTION:${description}`);
    lines.push(`STATUS:${status}`);
    if (priority) lines.push(`PRIORITY:${priority}`);
    if (due) lines.push(`DUE:${due}`);
    lines.push('CREATED:20261208T010000Z', 'DTSTAMP:20261208T010000Z');
    lines.push('END:VTODO', 'END:VCALENDAR');
    return lines.join('\r\n');
}

const remoteItems = [
    {
        id: 'good-alpha',
        href: `${REMOTE_CALENDAR_PATH}good-alpha.ics`,
        etag: 'etag-good-alpha-v1',
        calendarData: vtodo({
            uid: 'good-alpha',
            summary: 'Good remote task alpha',
            description: 'Accepted item applied during retry.',
            priority: 3,
            due: '20261209T083000Z',
        }),
    },
    {
        id: 'bad-broken',
        href: `${REMOTE_CALENDAR_PATH}bad-broken.ics`,
        etag: 'etag-bad-broken-v1',
        calendarData: badVtodo,
    },
    {
        id: 'good-beta',
        href: `${REMOTE_CALENDAR_PATH}good-beta.ics`,
        etag: 'etag-good-beta-v1',
        calendarData: vtodo({
            uid: 'good-beta',
            summary: 'Good remote task beta',
            description: 'Second accepted item in the same partial report.',
            status: 'IN-PROCESS',
            priority: 7,
            due: '20261211T120000Z',
        }),
    },
    {
        id: 'clean-delete',
        href: `${REMOTE_CALENDAR_PATH}clean-delete.ics`,
        etag: null,
        statusCode: 'HTTP/1.1 404 Not Found',
    },
    {
        id: 'conflict-delete',
        href: `${REMOTE_CALENDAR_PATH}conflict-delete.ics`,
        etag: null,
        statusCode: 'HTTP/1.1 404 Not Found',
    },
];

function parseVtodoLite(raw) {
    if (!raw || typeof raw !== 'string') {
        throw new Error('VTODO data is empty');
    }
    if (!/BEGIN:VTODO/.test(raw) || !/END:VTODO/.test(raw)) {
        const error = new Error('No VTODO component found');
        error.code = 'NO_VTODO';
        throw error;
    }

    const value = (property) => {
        const match = raw.match(new RegExp(`^${property}:(.*)$`, 'im'));
        return match ? match[1].trim() : null;
    };

    const due = value('DUE');
    if (due && !/^(\d{8}|\d{8}T\d{6}Z?)$/.test(due)) {
        const error = new Error(`Unparseable DUE value: ${due}`);
        error.code = 'VTODO_INVALID_DATE';
        error.repairable = true;
        throw error;
    }

    const uid = value('UID');
    const name = value('SUMMARY');
    if (!uid) {
        const error = new Error('VTODO is missing UID');
        error.code = 'VTODO_MISSING_UID';
        error.repairable = true;
        throw error;
    }
    if (!name) {
        const error = new Error('VTODO is missing SUMMARY');
        error.code = 'VTODO_MISSING_SUMMARY';
        error.repairable = true;
        throw error;
    }

    return {
        uid,
        name,
        note: value('DESCRIPTION'),
        status: value('STATUS') || 'NEEDS-ACTION',
        priority: value('PRIORITY') ? Number(value('PRIORITY')) : null,
        dueRaw: due,
        raw,
    };
}

function proposeRepair(raw) {
    const invalidDue = raw.match(/^DUE:(?!\d{8}(?:T\d{6}Z?)?$)(.*)$/im);
    const correctedDue = 'DUE:20261210T090000Z';
    let correctedRaw;
    const changes = [];

    if (invalidDue) {
        correctedRaw = raw.replace(/^DUE:.*$/im, correctedDue);
        changes.push({
            field: 'DUE',
            from: invalidDue[1],
            to: '20261210T090000Z',
        });
    } else if (/END:VTODO/.test(raw)) {
        correctedRaw = raw.replace(/END:VTODO/, `${correctedDue}\r\nEND:VTODO`);
        changes.push({ field: 'DUE', from: null, to: '20261210T090000Z' });
    } else {
        correctedRaw = `${raw}\r\n${correctedDue}`;
        changes.push({ field: 'DUE', from: null, to: '20261210T090000Z' });
    }

    return {
        correctedRaw,
        changes,
        confidence: 'high',
        rationale:
            'Replace the invalid calendar date with a valid UTC DATE-TIME; the operator may edit the preview before confirmation.',
    };
}

function createInitialStoreData() {
    const past = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const now = new Date().toISOString();
    return {
        version: 1,
        calendar: {
            id: 'cal-receipt-demo',
            name: 'Receipt Checkpoint Calendar',
            conflictResolution: 'manual',
        },
        cursor: {
            activeSyncToken: OLD_TOKEN,
            lastCommittedSyncToken: OLD_TOKEN,
            updatedAt: past,
        },
        tasks: {
            'clean-delete': {
                id: 101,
                uid: 'clean-delete',
                name: 'Task that remote deleted',
                note: 'This task has a normal remote 404 deletion.',
                status: 0,
                priority: null,
                due_date: null,
                updatedAt: past,
                createdAt: past,
                remoteHref: `${REMOTE_CALENDAR_PATH}clean-delete.ics`,
                etag: 'old-clean-etag',
            },
            'conflict-delete': {
                id: 102,
                uid: 'conflict-delete',
                name: 'Local edit — keep this version',
                note: 'Local change happened after the last sync while the remote copy was deleted.',
                status: 1,
                priority: 2,
                due_date: '2026-12-08T10:00:00.000Z',
                updatedAt: now,
                createdAt: past,
                remoteHref: `${REMOTE_CALENDAR_PATH}conflict-delete.ics`,
                etag: 'old-conflict-etag',
                localModifiedAfterSync: true,
            },
        },
        syncStates: {
            'clean-delete': {
                uid: 'clean-delete',
                taskId: 101,
                calendarId: 'cal-receipt-demo',
                etag: '"old-clean-etag"',
                remoteHref: `${REMOTE_CALENDAR_PATH}clean-delete.ics`,
                lastSyncedAt: past,
                syncStatus: 'synced',
            },
            'conflict-delete': {
                uid: 'conflict-delete',
                taskId: 102,
                calendarId: 'cal-receipt-demo',
                etag: '"old-conflict-etag"',
                remoteHref: `${REMOTE_CALENDAR_PATH}conflict-delete.ics`,
                lastSyncedAt: past,
                syncStatus: 'synced',
            },
        },
        receipts: {},
        audit: [
            {
                at: past,
                event: 'seed',
                message:
                    'Seeded one clean remote deletion and one local-modified/remote-deleted conflict.',
            },
        ],
    };
}

module.exports = {
    OLD_TOKEN,
    NEXT_TOKEN,
    REMOTE_CALENDAR_PATH,
    LOCAL_CALENDAR_PATH,
    remoteItems,
    badVtodo,
    fixedBadVtodo,
    parseVtodoLite,
    proposeRepair,
    createInitialStoreData,
};
