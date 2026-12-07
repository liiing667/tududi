const http = require('http');
const {
    OLD_TOKEN,
    NEXT_TOKEN,
    REMOTE_CALENDAR_PATH,
    LOCAL_CALENDAR_PATH,
    remoteItems,
} = require('./scenario');
const {
    buildMultistatusReport,
    parseSyncRequestToken,
} = require('./xml-codec');
const { DemoCalendarStore } = require('./demo-store');

function readBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        req.on('data', (chunk) => chunks.push(chunk));
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        req.on('error', reject);
    });
}

function sendXml(res, statusCode, xml, headers = {}) {
    res.writeHead(statusCode, {
        'Content-Type': 'application/xml; charset=utf-8',
        ...headers,
    });
    res.end(xml);
}

function createRemoteRequestHandler({ log = console.log } = {}) {
    const requests = [];
    const reportXml = buildMultistatusReport({
        responses: remoteItems,
        syncToken: NEXT_TOKEN,
    });

    const handler = async (req, res) => {
        const url = new URL(
            req.url,
            `http://${req.headers.host || '127.0.0.1'}`
        );
        if (req.method === 'GET' && url.pathname === '/health') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
                JSON.stringify({
                    role: 'remote-calendar',
                    ok: true,
                    oldToken: OLD_TOKEN,
                    nextToken: NEXT_TOKEN,
                })
            );
            return;
        }

        if (
            (req.method === 'REPORT' || req.method === 'POST') &&
            url.pathname === '/remote/calendar'
        ) {
            const body = await readBody(req);
            let requestedToken = null;
            let xmlError = null;
            try {
                requestedToken = parseSyncRequestToken(body);
            } catch (error) {
                xmlError = error.message;
                log(`[remote] invalid REPORT XML: ${error.message}`);
            }
            requests.push({
                at: new Date().toISOString(),
                method: req.method,
                requestedToken,
                xmlError,
                bodyBytes: Buffer.byteLength(body),
            });
            log(
                `[remote] ${req.method} ${url.pathname} token=${JSON.stringify(requestedToken)} xmlError=${xmlError || 'none'}`
            );

            if (xmlError) {
                sendXml(
                    res,
                    400,
                    `<?xml version="1.0" encoding="utf-8"?><D:error xmlns:D="DAV:"><D:bad-request><message>${xmlError}</message></D:bad-request></D:error>`
                );
                return;
            }

            res.setHeader(
                'X-Remote-Sync-Token',
                Buffer.from(NEXT_TOKEN).toString('base64')
            );
            sendXml(res, 207, reportXml);
            return;
        }

        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
    };
    handler.requests = requests;
    return handler;
}

function startRemoteServer({
    host = '127.0.0.1',
    port = 18081,
    log = console.log,
} = {}) {
    const handler = createRemoteRequestHandler({ log });
    const server = http.createServer(handler);

    return new Promise((resolve, reject) => {
        server.on('error', reject);
        server.listen(port, host, () => {
            log(
                `[remote] CalDAV protocol fixture listening on http://${host}:${port}${REMOTE_CALENDAR_PATH}`
            );
            resolve({
                server,
                requests: handler.requests,
                url: `http://${host}:${port}/remote/calendar`,
            });
        });
    });
}

function escapeIcalText(value) {
    return String(value || '')
        .replace(/\\/g, '\\\\')
        .replace(/;/g, '\\;')
        .replace(/,/g, '\\,')
        .replace(/\r?\n/g, '\\n');
}

function taskToVtodo(task) {
    const status =
        task.status === 2
            ? 'COMPLETED'
            : task.status === 1
              ? 'IN-PROCESS'
              : 'NEEDS-ACTION';
    const lines = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//Receipt Checkpoint Local Service//EN',
        'BEGIN:VTODO',
        `UID:${task.uid}`,
        `SUMMARY:${escapeIcalText(task.name)}`,
    ];
    if (task.note) lines.push(`DESCRIPTION:${escapeIcalText(task.note)}`);
    lines.push(`STATUS:${status}`);
    if (task.priority !== null && task.priority !== undefined) {
        lines.push(
            `PRIORITY:${task.priority === 2 ? 3 : task.priority === 1 ? 5 : 7}`
        );
    }
    if (task.due_date) {
        const date = new Date(task.due_date);
        lines.push(
            `DUE:${date
                .toISOString()
                .replace(/[-:]/g, '')
                .replace(/\.\d{3}/, '')}`
        );
    }
    const stamp = new Date(task.updatedAt || Date.now())
        .toISOString()
        .replace(/[-:]/g, '')
        .replace(/\.\d{3}/, '');
    lines.push(
        `DTSTAMP:${stamp}`,
        `LAST-MODIFIED:${stamp}`,
        'END:VTODO',
        'END:VCALENDAR'
    );
    return lines.join('\r\n');
}

function createLocalCalendarRequestHandler({
    stateFile,
    log = console.log,
} = {}) {
    return async (req, res) => {
        const url = new URL(
            req.url,
            `http://${req.headers.host || '127.0.0.1'}`
        );
        const store = new DemoCalendarStore(stateFile);

        if (req.method === 'GET' && url.pathname === '/health') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
                JSON.stringify({
                    role: 'local-calendar-protocol',
                    ok: true,
                    path: LOCAL_CALENDAR_PATH,
                })
            );
            return;
        }

        if (req.method === 'GET' && url.pathname === '/api/tasks') {
            res.writeHead(200, {
                'Content-Type': 'application/json; charset=utf-8',
            });
            res.end(JSON.stringify(store.snapshotForClient(), null, 2));
            return;
        }

        const taskMatch = url.pathname.match(
            new RegExp(
                `^${LOCAL_CALENDAR_PATH.replace(/\//g, '\\/')}([^/]+)\\.ics$`
            )
        );
        if (req.method === 'GET' && taskMatch) {
            const uid = decodeURIComponent(taskMatch[1]);
            const task = store.getTaskByUid(uid);
            if (!task) {
                res.writeHead(404, {
                    'Content-Type': 'text/plain; charset=utf-8',
                });
                res.end(`VTODO ${uid} not found`);
                return;
            }
            res.writeHead(200, {
                'Content-Type': 'text/calendar; charset=utf-8',
                ETag: `"local-${task.uid}-${task.updatedAt}"`,
            });
            res.end(taskToVtodo(task));
            return;
        }

        if (
            (req.method === 'REPORT' ||
                req.method === 'PROPFIND' ||
                req.method === 'GET') &&
            (url.pathname === LOCAL_CALENDAR_PATH ||
                url.pathname === `${LOCAL_CALENDAR_PATH}/`)
        ) {
            if (req.method !== 'GET') {
                await readBody(req).catch(() => '');
            }
            const responses = Object.values(store.data.tasks).map((task) => ({
                href: `${LOCAL_CALENDAR_PATH}${encodeURIComponent(task.uid)}.ics`,
                etag: task.etag || `local-${task.uid}-${task.updatedAt}`,
                calendarData: taskToVtodo(task),
            }));
            const xml = buildMultistatusReport({ responses });
            sendXml(res, req.method === 'GET' ? 200 : 207, xml, {
                DAV: '1, 2, calendar-access',
            });
            return;
        }

        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
    };
}

function startLocalCalendarServer({
    stateFile,
    host = '127.0.0.1',
    port = 18082,
    log = console.log,
} = {}) {
    const handler = createLocalCalendarRequestHandler({ stateFile, log });
    const server = http.createServer(handler);

    return new Promise((resolve, reject) => {
        server.on('error', reject);
        server.listen(port, host, () => {
            log(
                `[local] calendar protocol service listening on http://${host}:${port}${LOCAL_CALENDAR_PATH}`
            );
            resolve({
                server,
                url: `http://${host}:${port}${LOCAL_CALENDAR_PATH}`,
            });
        });
    });
}

module.exports = {
    createRemoteRequestHandler,
    createLocalCalendarRequestHandler,
    startRemoteServer,
    startLocalCalendarServer,
    taskToVtodo,
};
