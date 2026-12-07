#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const { parseMultistatus } = require('./xml-codec');

function parseArgs(argv) {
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

function summaryFromCalendarData(calendarData) {
    const match = String(calendarData || '').match(/^SUMMARY:(.*)$/im);
    return match
        ? match[1].replace(/\\n/g, ' ').replace(/\\,/g, ',').trim()
        : null;
}

async function fetchText(url, options) {
    const response = await fetch(url, options);
    const text = await response.text();
    return { status: response.status, headers: response.headers, text };
}

async function runSecondClient(
    options = parseArgs(process.argv),
    { silent = false } = {}
) {
    const args = options;
    const baseUrl = (
        args['base-url'] || 'http://127.0.0.1:18082/caldav/demo/tasks/'
    ).replace(/\/?$/, '/');
    const reportBody = `<?xml version="1.0" encoding="utf-8"?>
<C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  <D:prop><D:getetag/><C:calendar-data/></D:prop>
  <C:filter><C:comp-filter name="VCALENDAR"><C:comp-filter name="VTODO"/></C:comp-filter></C:filter>
</C:calendar-query>`;

    const reportResponse = await fetchText(baseUrl, {
        method: 'REPORT',
        headers: {
            'Content-Type': 'application/xml; charset=utf-8',
            Depth: '1',
        },
        body: reportBody,
    });

    if (reportResponse.status !== 207) {
        throw new Error(
            `Second client REPORT failed: ${reportResponse.status} ${reportResponse.text.slice(0, 300)}`
        );
    }

    const parsed = parseMultistatus(reportResponse.text);
    const reportItems = parsed.responses.map((response) => ({
        href: response.href,
        uid:
            String(response.href || '')
                .split('/')
                .pop()
                ?.replace(/\.ics$/i, '') || null,
        etag: response.etag,
        summary: summaryFromCalendarData(response.calendarData),
    }));

    const expectedGets = [
        'good-alpha',
        'good-beta',
        'bad-task-001',
        'clean-delete',
        'conflict-delete',
    ];
    const gets = {};
    for (const uid of expectedGets) {
        const response = await fetchText(
            `${baseUrl}${encodeURIComponent(uid)}.ics`,
            {
                headers: { Accept: 'text/calendar' },
            }
        );
        gets[uid] = {
            status: response.status,
            etag: response.headers.get('etag'),
            summary: summaryFromCalendarData(response.text),
            bodyIncludesLocalEdit: response.text.includes('Local edit'),
            bodyIncludesRecovered: response.text.includes('Recovered bad task'),
        };
    }

    const result = {
        at: new Date().toISOString(),
        client: 'second-calendar-client',
        baseUrl,
        report: {
            status: reportResponse.status,
            count: reportItems.length,
            items: reportItems,
        },
        gets,
    };

    const json = JSON.stringify(result, null, 2);
    if (args.out) {
        fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
        fs.writeFileSync(args.out, `${json}\n`, 'utf8');
    }
    if (!silent) console.log(json);
    return result;
}

if (require.main === module) {
    runSecondClient().catch((error) => {
        console.error(
            JSON.stringify({ ok: false, error: error.message }, null, 2)
        );
        process.exit(1);
    });
}

module.exports = { runSecondClient, parseArgs };
