#!/usr/bin/env node

const fs = require('fs');
const path = require('path');

const runDir = path.resolve(
    process.argv[2] ||
        path.join(__dirname, '../../artifacts/caldav-receipt-run')
);
const readJson = (name) =>
    JSON.parse(fs.readFileSync(path.join(runDir, name), 'utf8'));

const verification = readJson('verification.json');
const receive = readJson('receive.json');
const confirm = readJson('confirm.json');
const retry1 = readJson('retry-1.json');
const afterClient = readJson('second-after.json');
const transport = readJson('transport.json');
const receipts = readJson('receipts.json');
const receipt = receipts.receipts.at(-1);
const status = readJson(
    fs.existsSync(path.join(runDir, 'status-new-process.json'))
        ? 'status-new-process.json'
        : 'status-final.json'
);

const lines = [];
lines.push('# CalDAV receipt checkpoint run report', '');
lines.push(`- Generated: ${new Date().toISOString()}`);
lines.push(
    `- Verification: **${verification.summary.passed}/${verification.summary.total} checks passed**`
);
lines.push('- Command: `npm run caldav:receipt-demo`');
lines.push(
    `- Transport: \`${transport.mode}\`${
        transport.mode.includes('in-process')
            ? ' (automatic sandbox fallback in run-demo.sh)'
            : ''
    }`
);
lines.push(`- Transport note: ${transport.reason}`, '');

lines.push('## Protocol checkpoint', '');
lines.push(
    `- Old cursor (XML reserved characters): \`${receive.cursor.before}\``
);
lines.push(`- Offered/next cursor: \`${receive.cursor.offered}\``);
lines.push(`- Raw report SHA-256: \`${receipt.response.rawXmlSha256}\``);
lines.push(`- Initial item summary: ${JSON.stringify(receive.summary)}`);
lines.push(
    `- Naive raw interpolation valid XML? ${receive.protocolChecks.naiveRawInterpolation.wellFormed}; error: ${
        receive.protocolChecks.naiveRawInterpolation.error || 'none'
    }`
);
lines.push(
    `- Escaped request well-formed: ${receive.protocolChecks.escapedRequestWellFormed}`,
    ''
);

lines.push('## Confirmation and retry', '');
lines.push(`- Confirmation ID: \`${confirm.confirmationId}\``);
lines.push(`- Plan hash: \`${confirm.planHash}\``);
lines.push(`- Confirmation fingerprint: \`${confirm.fingerprint}\``);
lines.push(
    '- Repaired item: `bad-broken` -> UID `bad-task-001`, corrected SUMMARY/DUE'
);
lines.push(
    `- Conflict decision: \`conflict-delete=${confirm.decisions['conflict-delete']}\``
);
lines.push(
    `- First retry: ${retry1.application.failedCount} failures, cursorCommitted=${retry1.application.cursorCommitted}`,
    ''
);

lines.push('## Second client after restart', '');
for (const item of afterClient.report.items) {
    lines.push(`- REPORT ${item.uid}: \`${item.summary}\` (${item.href})`);
}
lines.push('');
for (const [uid, get] of Object.entries(afterClient.gets)) {
    lines.push(
        `- GET ${uid}.ics -> ${get.status}${get.summary ? `: ${get.summary}` : ''}`
    );
}
lines.push('');

lines.push('## Durable status', '');
lines.push(`- Active cursor: \`${status.snapshot.cursor.activeSyncToken}\``);
lines.push(`- Task count: ${status.snapshot.tasks.length}`);
for (const task of status.snapshot.tasks) {
    lines.push(
        `- ${task.uid}: ${task.name}${
            task.conflictDecision
                ? ` [conflict choice: ${task.conflictDecision}]`
                : ''
        }`
    );
}
const conflictState = status.snapshot.syncStates.find(
    (state) => state.uid === 'conflict-delete'
);
if (conflictState) {
    lines.push(
        `- Conflict sync state: ${JSON.stringify({
            syncStatus: conflictState.syncStatus,
            remoteHref: conflictState.remoteHref,
            confirmationId: conflictState.confirmationId,
        })}`
    );
}
lines.push('');

const readLogTailSummary = (fileName, patterns) => {
    const file = path.join(runDir, 'evidence', fileName);
    if (!fs.existsSync(file)) return null;
    const text = fs.readFileSync(file, 'utf8');
    return patterns
        .map((pattern) => text.match(pattern)?.[0]?.replace(/\s+/g, ' ').trim())
        .filter(Boolean)
        .join('; ');
};

const jestSummary = readLogTailSummary('jest-receipt-tests.log', [
    /Test Suites:.*$/m,
    /Tests:.*$/m,
]);
const nodeSummary = readLogTailSummary('node-test.log', [
    /# tests \d+/,
    /# pass \d+/,
    /# fail \d+/,
]);

lines.push('## Automated checks', '');
lines.push(
    `- End-to-end scenario verifier: **${verification.summary.passed}/${verification.summary.total} passed**`
);
if (jestSummary)
    lines.push(
        `- Focused Jest receipt/PullPhase/engine/merge tests: ${jestSummary}`
    );
if (nodeSummary)
    lines.push(`- Dependency-free Node checkpoint test: ${nodeSummary}`);
lines.push('');

lines.push('## Checks', '');
for (const check of verification.checks) {
    lines.push(`- [${check.ok ? 'x' : ' '}] ${check.name}`);
}
lines.push('');
lines.push(
    'Evidence logs are in `evidence/`; machine-readable outputs are the JSON files in this directory.'
);

fs.writeFileSync(
    path.join(runDir, 'REPORT.md'),
    `${lines.join('\n')}\n`,
    'utf8'
);
console.log(path.join(runDir, 'REPORT.md'));
