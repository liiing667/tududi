#!/usr/bin/env node

const path = require('path');
const {
    startRemoteServer,
    startLocalCalendarServer,
} = require('./protocol-servers');

function parseArgs(argv) {
    const args = { _: [] };
    for (let i = 2; i < argv.length; i += 1) {
        const token = argv[i];
        if (token.startsWith('--')) {
            const key = token.slice(2);
            const next = argv[i + 1];
            if (next === undefined || next.startsWith('--')) {
                args[key] = true;
            } else {
                args[key] = next;
                i += 1;
            }
        } else {
            args._.push(token);
        }
    }
    return args;
}

async function main() {
    const args = parseArgs(process.argv);
    const role = args.role;
    const stateFile = path.resolve(
        args.state ||
            path.join(
                __dirname,
                '../../../artifacts/caldav-receipt-run/state.json'
            )
    );
    const host = args.host || '127.0.0.1';
    const port = Number(args.port || (role === 'remote' ? 18081 : 18082));

    if (role === 'remote') {
        await startRemoteServer({ host, port });
    } else if (role === 'local') {
        await startLocalCalendarServer({ stateFile, host, port });
    } else {
        throw new Error('--role must be remote or local');
    }
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
