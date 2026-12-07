const {
    escapeXmlText,
} = require('../../backend/modules/caldav/sync/receipt-checkpoint');

function decodeXmlEntities(value) {
    if (value === null || value === undefined) return '';
    return String(value).replace(
        /&#x([0-9a-fA-F]+);|&#(\d+);|&(amp|lt|gt|quot|apos);/g,
        (match, hex, decimal, named) => {
            if (hex) return String.fromCodePoint(parseInt(hex, 16));
            if (decimal) return String.fromCodePoint(parseInt(decimal, 10));
            return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[named];
        }
    );
}

/**
 * Small strict checker for the controlled protocol messages in this scenario.
 * It is not a general XML parser, but it proves that reserved token characters
 * would make the raw REPORT body unparsable and that escaping repairs it.
 */
function assertWellFormedXml(xml) {
    if (typeof xml !== 'string' || xml.length === 0) {
        throw new Error('XML document is empty');
    }

    const withoutCommentsAndPis = xml
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/<\?[\s\S]*?\?>/g, '')
        .replace(/<!DOCTYPE[\s\S]*?>/gi, '');

    const entityProblem = withoutCommentsAndPis.match(
        /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/
    );
    if (entityProblem) {
        throw new Error(`Invalid XML entity near "${entityProblem[0]}"`);
    }

    const tagPattern = /<\/?[A-Za-z_][^>]*?\/?>/g;
    const stack = [];
    let match;
    while ((match = tagPattern.exec(withoutCommentsAndPis)) !== null) {
        const tag = match[0];
        if (tag.startsWith('</')) {
            const name = tag.slice(2).replace(/>$/, '').trim();
            const expected = stack.pop();
            if (expected !== name) {
                throw new Error(
                    `Mismatched XML closing tag </${name}>; expected </${expected || '?'}>`
                );
            }
        } else if (tag.endsWith('/>')) {
            continue;
        } else {
            const name = tag.slice(1).match(/^[A-Za-z_][\w:.-]*/)[0];
            stack.push(name);
        }
    }

    if (stack.length > 0) {
        throw new Error(`Unclosed XML tag(s): ${stack.join(', ')}`);
    }
    return true;
}

function extractTaggedText(block, tagName) {
    const pattern = new RegExp(
        `<(?:[A-Za-z_][\\w.-]*:)?${tagName}\\b[^>]*>([\\s\\S]*?)<\\/(?:[A-Za-z_][\\w.-]*:)?${tagName}>`,
        'i'
    );
    const match = block.match(pattern);
    return match ? decodeXmlEntities(match[1].trim()) : null;
}

function extractAllTaggedText(block, tagName) {
    const pattern = new RegExp(
        `<(?:[A-Za-z_][\\w.-]*:)?${tagName}\\b[^>]*>([\\s\\S]*?)<\\/(?:[A-Za-z_][\\w.-]*:)?${tagName}>`,
        'gi'
    );
    const values = [];
    let match;
    while ((match = pattern.exec(block)) !== null) {
        values.push(decodeXmlEntities(match[1].trim()));
    }
    return values;
}

function parseMultistatus(xml) {
    assertWellFormedXml(xml);

    const responsePattern =
        /<(?:[A-Za-z_][\w.-]*:)?response\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?response>/gi;
    const responses = [];
    let responseMatch;

    while ((responseMatch = responsePattern.exec(xml)) !== null) {
        const block = responseMatch[1];
        const statuses = extractAllTaggedText(block, 'status');
        const responseStatus = extractTaggedText(block, 'status');
        const etags = extractAllTaggedText(block, 'getetag');
        const calendarData = extractTaggedText(block, 'calendar-data');
        responses.push({
            href: extractTaggedText(block, 'href'),
            etag: etags[0] ? etags[0].replace(/^"|"$/g, '') : null,
            etagRaw: etags[0] || null,
            status: responseStatus || statuses.join(' '),
            statuses,
            calendarData,
        });
    }

    return {
        responses,
        syncToken: extractTaggedText(xml, 'sync-token'),
    };
}

function parseSyncRequestToken(body) {
    assertWellFormedXml(body);
    return extractTaggedText(body, 'sync-token');
}

function buildMultistatusReport({ responses = [], syncToken = null } = {}) {
    const responseXml = responses
        .map((response) => {
            const href = escapeXmlText(response.href || '');
            if (
                response.statusCode &&
                String(response.statusCode).includes('404')
            ) {
                return `    <D:response>
      <D:href>${href}</D:href>
      <D:propstat>
        <D:prop>
          <D:getetag/>
        </D:prop>
        <D:status>HTTP/1.1 404 Not Found</D:status>
      </D:propstat>
    </D:response>`;
            }

            const etag = response.etag
                ? `"${escapeXmlText(response.etag)}"`
                : '';
            const calendarData = response.calendarData
                ? escapeXmlText(response.calendarData)
                : '';
            return `    <D:response>
      <D:href>${href}</D:href>
      <D:propstat>
        <D:prop>
          <D:getetag>${etag}</D:getetag>
${calendarData ? `          <C:calendar-data>${calendarData}</C:calendar-data>\n` : ''}        </D:prop>
        <D:status>HTTP/1.1 200 OK</D:status>
      </D:propstat>
    </D:response>`;
        })
        .join('\n');

    const tokenXml = syncToken
        ? `  <D:sync-token>${escapeXmlText(syncToken)}</D:sync-token>\n`
        : '';

    return `<?xml version="1.0" encoding="utf-8"?>
<D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
${responseXml}
${tokenXml}</D:multistatus>
`;
}

module.exports = {
    decodeXmlEntities,
    assertWellFormedXml,
    parseMultistatus,
    parseSyncRequestToken,
    buildMultistatusReport,
};
