import type { Project } from '../entities/Project';
import type { Tag } from '../entities/Tag';

export type InboxConversionKind = 'task' | 'note' | 'project';

export interface UnknownHashToken {
    raw: string;
    name: string;
    index: number;
}

const RECOGNIZED_HASHTAG_NAME = /^[A-Za-z0-9_-]+$/;

// Finds hash-like words that the parser did not turn into tags. The preview
// keeps these as ordinary text; the user may either leave them in the title
// or explicitly promote one to a selected tag.
export const findUnknownHashTokens = (
    content: string,
    recognizedTagNames: string[] = []
): UnknownHashToken[] => {
    const recognized = new Set(
        recognizedTagNames.map((name) => name.trim().toLowerCase())
    );
    const pattern = /(^|[\s\n])(#[^\s#@+~]+)/g;
    const tokens: UnknownHashToken[] = [];
    let match: RegExpExecArray | null;

    while ((match = pattern.exec(content)) !== null) {
        const raw = match[2];
        const name = raw.slice(1);
        if (!name || RECOGNIZED_HASHTAG_NAME.test(name)) continue;
        if (recognized.has(name.toLowerCase())) continue;
        if (tokens.some((token) => token.raw === raw)) continue;
        tokens.push({ raw, name, index: match.index + match[1].length });
    }

    return tokens;
};

export const splitTitleAndBody = (
    cleanedContent: string
): {
    title: string;
    body: string;
} => {
    const lines = cleanedContent.replace(/\r\n/g, '\n').split('\n');
    return {
        title: (lines[0] || '').trim(),
        body: lines.slice(1).join('\n').trim(),
    };
};

export const tagObjectsFromNames = (
    tagNames: string[],
    availableTags: Tag[] = []
): Tag[] =>
    tagNames
        .map((name) => name.trim())
        .filter(Boolean)
        .filter(
            (name, index, all) =>
                all.findIndex(
                    (candidate) =>
                        candidate.toLowerCase() === name.toLowerCase()
                ) === index
        )
        .map((name) => {
            const existing = availableTags.find(
                (tag) => tag.name.toLowerCase() === name.toLowerCase()
            );
            return existing || ({ name } as Tag);
        });

export const findProjectByUid = (
    projects: Project[],
    projectUid?: string | null
): Project | undefined =>
    projects.find((project) => project.uid === projectUid);

export const removeExactToken = (text: string, raw: string): string =>
    text
        .replace(raw, ' ')
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/\s*\n\s*/g, '\n')
        .trim();
