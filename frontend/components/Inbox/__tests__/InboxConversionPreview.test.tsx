import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import InboxConversionPreview from '../InboxConversionPreview';
import {
    analyzeInboxText,
    processInboxItemWithStore,
} from '../../../utils/inboxService';
import {
    createNote,
    updateNote,
    fetchNoteBySlug,
} from '../../../utils/notesService';

jest.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (_key: string, fallback?: string) => fallback || _key,
    }),
}));

jest.mock('@heroicons/react/24/outline', () => ({
    XMarkIcon: () => null,
    ExclamationTriangleIcon: () => null,
    CheckCircleIcon: () => null,
}));

jest.mock('../../../utils/inboxService', () => ({
    analyzeInboxText: jest.fn(),
    processInboxItemWithStore: jest.fn(),
    getInboxAttachmentDownloadUrl: (itemUid: string, attachmentUid: string) =>
        `/api/inbox/${itemUid}/attachments/${attachmentUid}/download`,
}));

jest.mock('../../../utils/tasksService', () => ({
    createTask: jest.fn(),
    updateTask: jest.fn(),
}));

jest.mock('../../../utils/notesService', () => ({
    createNote: jest.fn(),
    updateNote: jest.fn(),
    fetchNoteBySlug: jest.fn(),
}));

jest.mock('../../../utils/projectsService', () => ({
    createProject: jest.fn(),
    updateProject: jest.fn(),
}));

jest.mock('../../../utils/focus', () => ({
    getFocus: () => null,
}));

const attachment = (uid: string, name: string, mime = 'text/plain') => ({
    uid,
    original_filename: name,
    stored_filename: `${uid}-${name}`,
    file_size: 12,
    mime_type: mime,
    file_url: `/api/uploads/inbox/${uid}-${name}`,
    created_at: '2026-12-08T01:00:00.000Z',
    updated_at: '2026-12-08T01:00:00.000Z',
});

const item = {
    uid: 'inbox-1',
    content: '准备客户材料 明天 #review #待确认井号词',
    title: '准备客户材料 明天 #review #待确认井号词',
    status: 'added',
    created_at: '2026-12-08T01:00:00.000Z',
    attachments: [
        attachment('att-1', 'first.txt'),
        attachment('att-2', 'second.pdf', 'application/pdf'),
    ],
};

const projects = [{ uid: 'project-1', name: '客户项目' } as any];

const noteAnalysis = {
    parsed_tags: ['review'],
    parsed_projects: [],
    cleaned_content: '准备客户材料 明天 #待确认井号词',
    parsed_due_date: null,
    parsed_due_time: null,
    parsed_reminder_at: null,
    parsed_date_text: null,
    parsed_recurrence: null,
    parsed_person: null,
    parsed_assignee: null,
    parsed_area: null,
    suggested_type: 'note',
    suggested_reason: null,
};

const taskAnalysis = {
    ...noteAnalysis,
    cleaned_content: '准备客户材料',
    parsed_due_date: '2026-12-09',
    parsed_date_text: '明天',
    suggested_type: 'task',
    suggested_reason: 'date_detected',
};

describe('InboxConversionPreview', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        (analyzeInboxText as jest.Mock).mockImplementation(
            (_content: string, options?: { parseDates?: boolean }) =>
                Promise.resolve(
                    options?.parseDates === false ? noteAnalysis : taskAnalysis
                )
        );
        (createNote as jest.Mock).mockResolvedValue({
            uid: 'note-1',
            title: '准备客户材料 明天 #待确认井号词',
            content: noteAnalysis.cleaned_content,
            tags: [{ name: 'review' }],
        });
        (updateNote as jest.Mock).mockResolvedValue({ uid: 'note-1' });
        (fetchNoteBySlug as jest.Mock).mockResolvedValue({
            uid: 'note-1',
            title: '准备客户材料 明天 #待确认井号词',
            content:
                '准备客户材料 明天 #待确认井号词\n\n[first.txt](/api/note/note-1/attachments/note-att-1/download)',
        });
    });

    it('keeps an unrecognized hash word, lets the user change selection, and recovers a partial attachment move without duplicate links', async () => {
        const onOpenTarget = jest.fn();
        render(
            <InboxConversionPreview
                item={item as any}
                initialKind="note"
                projects={projects}
                onClose={jest.fn()}
                onOpenTarget={onOpenTarget}
            />
        );

        await waitFor(() =>
            expect(screen.getByTestId('conversion-title-input')).toHaveValue(
                '准备客户材料 明天 #待确认井号词'
            )
        );
        const titleInput = screen.getByTestId(
            'conversion-title-input'
        ) as HTMLInputElement;
        expect(
            screen.getByTestId('conversion-unknown-hashes')
        ).toHaveTextContent('#待确认井号词');
        expect(titleInput.value).toContain('#待确认井号词');
        expect(titleInput.value).not.toContain('#review');

        // Modify the conversion selection from Note to Task and back, and
        // choose the target project plus an additional tag.
        fireEvent.click(screen.getByTestId('conversion-kind-task'));
        await waitFor(() =>
            expect(screen.getByTestId('conversion-due-date-input')).toHaveValue(
                '2026-12-09'
            )
        );
        fireEvent.click(screen.getByTestId('conversion-kind-note'));
        await waitFor(() =>
            expect(screen.getByTestId('conversion-title-input')).toHaveValue(
                '准备客户材料 明天 #待确认井号词'
            )
        );

        fireEvent.change(screen.getByTestId('conversion-project-select'), {
            target: { value: 'project-1' },
        });
        fireEvent.change(screen.getByTestId('conversion-tag-input'), {
            target: { value: '客户复盘' },
        });
        fireEvent.keyDown(screen.getByTestId('conversion-tag-input'), {
            key: 'Enter',
        });
        expect(
            screen.getByTestId(`conversion-tag-客户复盘`)
        ).toBeInTheDocument();

        const partialResult = {
            status: 'added',
            conversion_status: 'partial',
            conversion_attempts: 1,
            target_type: 'note',
            target_uid: 'note-1',
            last_error: 'second.pdf: EISDIR',
            move: {
                moved: [
                    {
                        uid: 'note-att-1',
                        original_filename: 'first.txt',
                        stored_filename: 'att-1-first.txt',
                        mime_type: 'text/plain',
                        file_url: '/api/uploads/note-files/att-1-first.txt',
                    },
                ],
                failed: [
                    {
                        uid: 'att-2',
                        original_filename: 'second.pdf',
                        code: 'EISDIR',
                    },
                ],
            },
        };
        (processInboxItemWithStore as jest.Mock).mockResolvedValueOnce(
            partialResult
        );
        (processInboxItemWithStore as jest.Mock).mockResolvedValueOnce({
            status: 'processed',
            conversion: {
                status: 'completed',
                attempts: 2,
                target_type: 'note',
                target_uid: 'note-1',
                move: { moved: [{ uid: 'note-att-2' }], failed: [] },
            },
        });

        fireEvent.click(screen.getByTestId('conversion-confirm'));

        await waitFor(() =>
            expect(
                screen.getByTestId('conversion-partial-alert')
            ).toBeInTheDocument()
        );
        expect(createNote).toHaveBeenCalledTimes(1);
        const createdPayload = (createNote as jest.Mock).mock.calls[0][0];
        expect(createdPayload.title).toContain('#待确认井号词');
        expect(createdPayload.project_uid).toBe('project-1');
        expect(createdPayload.tags.map((tag: any) => tag.name)).toEqual(
            expect.arrayContaining(['review', '客户复盘'])
        );
        expect(processInboxItemWithStore).toHaveBeenNthCalledWith(
            1,
            'inbox-1',
            {
                note_uid: 'note-1',
            }
        );

        // Recovery refreshes the note body (including the first link), then
        // the retry update must not overwrite that link.
        await waitFor(() =>
            expect(fetchNoteBySlug).toHaveBeenCalledWith('note-1')
        );
        fireEvent.click(screen.getByTestId('conversion-confirm'));

        await waitFor(() =>
            expect(screen.getByTestId('conversion-success')).toBeInTheDocument()
        );
        expect(updateNote).toHaveBeenCalledWith(
            'note-1',
            expect.objectContaining({
                content: expect.stringContaining(
                    '/api/note/note-1/attachments/note-att-1/download'
                ),
            })
        );
        expect(processInboxItemWithStore).toHaveBeenNthCalledWith(
            2,
            'inbox-1',
            {
                note_uid: 'note-1',
            }
        );

        fireEvent.click(screen.getByTestId('conversion-open-target'));
        expect(onOpenTarget).toHaveBeenCalledWith({
            kind: 'note',
            uid: 'note-1',
        });
    });

    it('hydrates an existing partial note when reopened so retry preserves its links', async () => {
        (fetchNoteBySlug as jest.Mock).mockResolvedValueOnce({
            uid: 'note-reopen-1',
            title: '重开后的客户笔记 #待确认井号词',
            content:
                '重开后的正文 #待确认井号词\n\n[first.txt](/api/note/note-reopen-1/attachments/note-att-1/download)',
            tags: [{ name: 'review' }, { name: '客户复盘' }],
            project_uid: 'project-1',
        });
        (processInboxItemWithStore as jest.Mock).mockResolvedValueOnce({
            status: 'processed',
            conversion_status: 'completed',
            conversion_attempts: 2,
            target_type: 'note',
            target_uid: 'note-reopen-1',
            move: { moved: [{ uid: 'note-att-2' }], failed: [] },
        });

        const reopenedItem = {
            uid: 'inbox-reopen-1',
            content: '准备客户材料 明天 #review #待确认井号词',
            title: '准备客户材料 明天 #review #待确认井号词',
            status: 'added',
            created_at: '2026-12-08T01:00:00.000Z',
            conversion_status: 'partial',
            target_type: 'note',
            target_uid: 'note-reopen-1',
            conversion_attempts: 1,
            last_conversion_error: 'second.pdf: EISDIR',
            attachments: [attachment('att-2', 'second.pdf', 'application/pdf')],
        };

        render(
            <InboxConversionPreview
                item={reopenedItem as any}
                initialKind="note"
                projects={projects}
                onClose={jest.fn()}
            />
        );

        await waitFor(() =>
            expect(screen.getByTestId('conversion-title-input')).toHaveValue(
                '重开后的客户笔记 #待确认井号词'
            )
        );
        await waitFor(() => {
            const bodyInput = screen.getByTestId(
                'conversion-body-input'
            ) as HTMLTextAreaElement;
            expect(bodyInput.value).toContain(
                '/api/note/note-reopen-1/attachments/note-att-1/download'
            );
        });
        expect(
            screen.getByTestId('conversion-partial-alert')
        ).toHaveTextContent('second.pdf: EISDIR');
        expect(screen.getByTestId('conversion-target-uid')).toHaveTextContent(
            'note-reopen-1'
        );

        fireEvent.click(screen.getByTestId('conversion-confirm'));

        await waitFor(() =>
            expect(screen.getByTestId('conversion-success')).toBeInTheDocument()
        );
        expect(createNote).not.toHaveBeenCalled();
        expect(updateNote).toHaveBeenCalledWith(
            'note-reopen-1',
            expect.objectContaining({
                title: '重开后的客户笔记 #待确认井号词',
                content: expect.stringContaining(
                    '/api/note/note-reopen-1/attachments/note-att-1/download'
                ),
                project_uid: 'project-1',
            })
        );
        const retryContent = (updateNote as jest.Mock).mock.calls[0][1]
            .content as string;
        expect(
            retryContent.match(
                /\/api\/note\/note-reopen-1\/attachments\/note-att-1\/download/g
            )
        ).toHaveLength(1);
        expect(processInboxItemWithStore).toHaveBeenCalledWith(
            'inbox-reopen-1',
            { note_uid: 'note-reopen-1' }
        );
    });
});
