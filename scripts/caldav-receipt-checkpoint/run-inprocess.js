#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const { executeCommand, parseArgs } = require('./sync-client');
const { runSecondClient } = require('./second-client');
const { createDirectTransport } = require('./direct-transport');

function parseCliArgs(argv) {
    const args = {};
    for (let i = 2; i < argv.length; i += 1) {
        if (argv[i].startsWith('--')) {
            const key = argv[i].slice(2);
            args[key] =
                argv[i + 1] && !argv[i + 1].startsWith('--')
                    ? argv[i + 1]
                    : true;
            if (args[key] !== true) i += 1;
        }
    }
    return args;
}

function writeMarker(file, payload) {
    fs.writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}

async function main() {
    const cliArgs = parseCliArgs(process.argv);
    const rootDir = path.resolve(__dirname, '../..');
    const runDir = path.resolve(
        cliArgs['run-dir'] || path.join(rootDir, 'artifacts/caldav-receipt-run')
    );
    const logDir = path.join(runDir, 'logs');
    const stateFile = path.join(runDir, 'state.json');

    fs.rmSync(runDir, { recursive: true, force: true });
    fs.mkdirSync(logDir, { recursive: true });

    const transport = createDirectTransport({ stateFile });
    globalThis.fetch = transport.fetch;

    const outputPath = (name) => path.join(runDir, name);
    const invokeSync = async (command, argv) => {
        const parsed = parseArgs(['node', 'sync-client.js', command, ...argv]);
        return executeCommand(command, parsed, { silent: true });
    };

    fs.writeFileSync(
        path.join(runDir, 'transport.json'),
        JSON.stringify(
            {
                mode: 'in-process-http-handler-loopback',
                reason: 'Execution sandbox blocks socket listen/connect with EPERM; the real HTTP request handlers and protocol code are invoked directly.',
                at: new Date().toISOString(),
                tcpOrchestration:
                    'scripts/caldav-receipt-checkpoint/run-demo.sh',
            },
            null,
            2
        ),
        'utf8'
    );

    const receive = await invokeSync('receive', [
        '--state',
        stateFile,
        '--remote-url',
        'http://127.0.0.1:18081/remote/calendar',
        '--out',
        outputPath('receive.json'),
    ]);
    const receiptId = receive.receiptId;
    console.log(
        `[inprocess] receive ok receipt=${receiptId} summary=${JSON.stringify(receive.summary)}`
    );

    const previewInitial = await invokeSync('preview', [
        '--state',
        stateFile,
        '--receipt',
        receiptId,
        '--out',
        outputPath('preview-initial.json'),
    ]);
    console.log(
        `[inprocess] initial preview ready=${previewInitial.ready} blocking=${previewInitial.blocking.length}`
    );

    const beforeGeneration = transport.restartLocalHandler();
    writeMarker(outputPath('restart-before-confirm.json'), {
        label: 'restart-before-confirm.json',
        transport: 'in-process-loopback',
        restartedAt: new Date().toISOString(),
        previousGeneration: 0,
        generation: beforeGeneration,
        note: 'Local calendar request handler was discarded and recreated from durable state.',
    });
    await invokeSync('status', [
        '--state',
        stateFile,
        '--out',
        outputPath('status-after-restart.json'),
    ]);

    const confirm = await invokeSync('confirm', [
        '--state',
        stateFile,
        '--receipt',
        receiptId,
        '--accept-proposed-fix',
        'bad-broken',
        '--curated-fix',
        'bad-broken',
        '--decision',
        'conflict-delete=keep_local',
        '--confirmed-by',
        'demo-operator',
        '--note',
        'Preview correction accepted; local edit wins over remote deletion',
        '--out',
        outputPath('confirm.json'),
    ]);
    console.log(`[inprocess] confirmed planHash=${confirm.planHash}`);

    const previewConfirmed = await invokeSync('preview', [
        '--state',
        stateFile,
        '--receipt',
        receiptId,
        '--confirmed',
        '--out',
        outputPath('preview-confirmed.json'),
    ]);
    if (!previewConfirmed.matchesStoredConfirmation) {
        throw new Error(
            'Confirmed preview hash did not match stored confirmation'
        );
    }

    const secondBeforeArgs = parseArgs([
        'node',
        'second-client.js',
        '--base-url',
        'http://127.0.0.1:18082/caldav/demo/tasks/',
        '--out',
        outputPath('second-before.json'),
    ]);
    await runSecondClient(secondBeforeArgs, { silent: true });
    console.log('[inprocess] second client before retry read');

    const retry1 = await invokeSync('retry', [
        '--state',
        stateFile,
        '--receipt',
        receiptId,
        '--out',
        outputPath('retry-1.json'),
    ]);
    if (!retry1.ok) throw new Error('First retry had failed actions');
    console.log(
        `[inprocess] retry-1 committed=${retry1.application.cursorCommitted} token=${retry1.storeCursor.activeSyncToken}`
    );

    const retry2 = await invokeSync('retry', [
        '--state',
        stateFile,
        '--receipt',
        receiptId,
        '--out',
        outputPath('retry-2.json'),
    ]);
    if (!retry2.ok) throw new Error('Idempotent retry had failed actions');
    console.log(`[inprocess] retry-2 planHash=${retry2.planHash}`);

    const afterGeneration = transport.restartLocalHandler();
    writeMarker(outputPath('restart-after-retry.json'), {
        label: 'restart-after-retry.json',
        transport: 'in-process-loopback',
        restartedAt: new Date().toISOString(),
        previousGeneration: beforeGeneration,
        generation: afterGeneration,
        note: 'Local calendar request handler restarted after commit; next read loads state from disk.',
    });

    const secondAfterArgs = parseArgs([
        'node',
        'second-client.js',
        '--base-url',
        'http://127.0.0.1:18082/caldav/demo/tasks/',
        '--out',
        outputPath('second-after.json'),
    ]);
    await runSecondClient(secondAfterArgs, { silent: true });

    await invokeSync('status', [
        '--state',
        stateFile,
        '--out',
        outputPath('status-final.json'),
    ]);
    console.log(
        '[inprocess] scenario artifacts written; run verify-demo.js next'
    );
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
