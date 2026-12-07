const { EventEmitter } = require('events');
const {
    createRemoteRequestHandler,
    createLocalCalendarRequestHandler,
} = require('./protocol-servers');

/**
 * In-process loopback transport for sandboxes where bind/connect syscalls are
 * blocked (Codex's network-disabled execution profile returns EPERM for
 * listen/connect).  It invokes the exact same http request handlers and XML
 * protocol code as the TCP servers; only the kernel socket boundary is replaced
 * by a mocked IncomingMessage/ServerResponse pair.  `run-demo.sh` remains the
 * real TCP/orchestration path for environments that allow local listening.
 */
function createDirectTransport({
    stateFile,
    remoteLog = () => {},
    localLog = () => {},
} = {}) {
    let remoteHandler = createRemoteRequestHandler({ log: remoteLog });
    let localGeneration = 0;
    let localHandler = createLocalCalendarRequestHandler({
        stateFile,
        log: localLog,
    });

    function restartLocalHandler() {
        localGeneration += 1;
        localHandler = createLocalCalendarRequestHandler({
            stateFile,
            log: localLog,
        });
        return localGeneration;
    }

    async function invokeHandler(handler, urlString, init = {}) {
        const req = new EventEmitter();
        req.method = init.method || 'GET';
        req.url = urlString;
        req.headers = { ...(init.headers || {}) };

        const chunks = [];
        let statusCode = 200;
        const headers = {};
        let resolveResponse;
        const responseReady = new Promise((resolve) => {
            resolveResponse = resolve;
        });

        const res = {
            statusCode,
            setHeader(name, value) {
                headers[String(name).toLowerCase()] = String(value);
            },
            writeHead(status, responseHeaders = {}) {
                statusCode = status;
                for (const [name, value] of Object.entries(responseHeaders)) {
                    headers[String(name).toLowerCase()] = String(value);
                }
            },
            end(chunk) {
                if (chunk !== undefined && chunk !== null) {
                    chunks.push(
                        Buffer.isBuffer(chunk)
                            ? chunk
                            : Buffer.from(String(chunk))
                    );
                }
                resolveResponse();
            },
        };
        res.getHeader = (name) => headers[String(name).toLowerCase()] || null;
        res.setHeader = res.setHeader.bind(res);

        const handlerPromise = Promise.resolve()
            .then(() => handler(req, res))
            .catch((error) => {
                if (!res.headersSent) {
                    res.writeHead(500, {
                        'Content-Type': 'application/json; charset=utf-8',
                    });
                }
                res.end(
                    JSON.stringify({
                        error: error.message,
                        code: error.code || null,
                    })
                );
            });

        setImmediate(() => {
            if (init.body) {
                req.emit('data', Buffer.from(init.body));
            }
            req.emit('end');
        });

        await responseReady;
        await handlerPromise;
        const body = Buffer.concat(chunks);

        return {
            status: statusCode,
            ok: statusCode >= 200 && statusCode < 300,
            headers: {
                get(name) {
                    return headers[String(name).toLowerCase()] ?? null;
                },
            },
            text: async () => body.toString('utf8'),
            arrayBuffer: async () => body,
        };
    }

    async function directFetch(urlString, init = {}) {
        const url = new URL(urlString);
        if (url.port === '18081' || url.pathname === '/remote/calendar') {
            return invokeHandler(remoteHandler, urlString, init);
        }
        if (
            url.port === '18082' ||
            url.pathname.startsWith('/caldav/demo/tasks')
        ) {
            return invokeHandler(localHandler, urlString, init);
        }
        throw new Error(
            `Direct transport has no protocol handler for ${urlString}`
        );
    }

    return {
        fetch: directFetch,
        restartLocalHandler,
        getLocalGeneration: () => localGeneration,
    };
}

module.exports = { createDirectTransport };
