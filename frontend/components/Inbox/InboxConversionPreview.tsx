import React, { useEffect, useMemo, useState } from 'react';
import {
    XMarkIcon,
    ExclamationTriangleIcon,
    CheckCircleIcon,
} from '@heroicons/react/24/outline';
import { useTranslation } from 'react-i18next';
import { InboxItem } from '../../entities/InboxItem';
import { Project } from '../../entities/Project';
import { Tag } from '../../entities/Tag';
import { Task } from '../../entities/Task';
import { Note } from '../../entities/Note';
import {
    analyzeInboxText,
    getInboxAttachmentDownloadUrl,
    processInboxItemWithStore,
} from '../../utils/inboxService';
import type {
    InboxAnalysis,
    ProcessInboxItemResult,
} from '../../utils/inboxService';
import {
    createTask,
    fetchTaskByUid,
    updateTask,
} from '../../utils/tasksService';
import {
    createNote,
    fetchNoteBySlug,
    updateNote,
} from '../../utils/notesService';
import {
    createProject,
    fetchProjectBySlug,
    updateProject,
} from '../../utils/projectsService';
import { getFocus } from '../../utils/focus';
import {
    findUnknownHashTokens,
    splitTitleAndBody,
    tagObjectsFromNames,
} from '../../utils/inboxConversion';
import type { InboxConversionKind } from '../../utils/inboxConversion';

interface InboxConversionPreviewProps {
    item: InboxItem;
    initialKind?: InboxConversionKind;
    projects: Project[];
    availableTags?: Tag[];
    onClose: () => void;
    onOpenTarget?: (target: { kind: InboxConversionKind; uid: string }) => void;
    onConverted?: (result: ProcessInboxItemResult) => void;
}

type PublishPhase = 'editing' | 'publishing' | 'partial' | 'success';

const KIND_LABELS: Record<InboxConversionKind, string> = {
    task: 'Task',
    note: 'Note',
    project: 'Project',
};

const InboxConversionPreview: React.FC<InboxConversionPreviewProps> = ({
    item,
    initialKind = 'task',
    projects,
    availableTags = [],
    onClose,
    onOpenTarget,
    onConverted,
}) => {
    const { t } = useTranslation();
    const existingTargetKind =
        item.target_type === 'task' ||
        item.target_type === 'note' ||
        item.target_type === 'project'
            ? (item.target_type as InboxConversionKind)
            : null;
    const [kind, setKind] = useState<InboxConversionKind>(
        existingTargetKind ?? initialKind
    );
    const [analysis, setAnalysis] = useState<InboxAnalysis | null>(null);
    const [loadingAnalysis, setLoadingAnalysis] = useState(true);
    const [title, setTitle] = useState('');
    const [body, setBody] = useState('');
    const [dueDate, setDueDate] = useState('');
    const [projectUid, setProjectUid] = useState('');
    const [tagNames, setTagNames] = useState<string[]>([]);
    const [tagInput, setTagInput] = useState('');
    const [currentItem, setCurrentItem] = useState<InboxItem>(item);
    const hasExistingTarget = Boolean(item.target_uid && item.target_type);
    const [phase, setPhase] = useState<PublishPhase>(
        item.conversion_status === 'partial' && hasExistingTarget
            ? 'partial'
            : 'editing'
    );
    const [createdTarget, setCreatedTarget] = useState<{
        kind: InboxConversionKind;
        uid: string;
    } | null>(
        item.target_uid && item.target_type
            ? {
                  kind: item.target_type as InboxConversionKind,
                  uid: item.target_uid,
              }
            : null
    );
    const [conversionResult, setConversionResult] =
        useState<ProcessInboxItemResult | null>(null);
    const [error, setError] = useState<string | null>(
        item.last_conversion_error || null
    );

    const itemUid = currentItem.uid || item.uid || '';
    const attachments = currentItem.attachments || item.attachments || [];
    const move = conversionResult?.conversion?.move;
    const failedAttachments = move?.failed || [];
    const movedAttachments = move?.moved || [];
    const failedUidSet = useMemo(
        () => new Set(failedAttachments.map((file) => file.uid)),
        [failedAttachments]
    );
    const unknownHashTokens = useMemo(
        () =>
            findUnknownHashTokens(
                currentItem.content || item.content || '',
                tagNames.length ? tagNames : analysis?.parsed_tags || []
            ),
        [currentItem.content, item.content, tagNames, analysis]
    );

    // Reopening a partially converted item must edit the row that already
    // exists, including Markdown links appended by an earlier successful
    // attachment move. Otherwise retrying could overwrite those links with
    // the freshly parsed source text.
    const hydrateExistingTarget = async (target: {
        kind: InboxConversionKind;
        uid: string;
    }) => {
        try {
            if (target.kind === 'task') {
                const saved = await fetchTaskByUid(target.uid);
                if (saved.name) setTitle(saved.name);
                if (saved.note) setBody(saved.note);
                if (saved.due_date) setDueDate(saved.due_date);
                const savedProjectUid =
                    saved.project_uid || saved.Project?.uid || '';
                if (savedProjectUid) setProjectUid(savedProjectUid);
                const savedTags = (
                    saved.tags ||
                    (saved as { Tags?: Tag[] }).Tags ||
                    []
                )
                    .map((tag) => tag.name)
                    .filter(Boolean);
                if (savedTags.length > 0) setTagNames(savedTags);
            } else if (target.kind === 'note') {
                const saved = await fetchNoteBySlug(target.uid);
                if (saved.title) setTitle(saved.title);
                if (saved.content) setBody(saved.content);
                const savedProjectUid =
                    saved.project_uid || saved.Project?.uid || '';
                if (savedProjectUid) setProjectUid(savedProjectUid);
                const savedTags = (saved.tags || saved.Tags || [])
                    .map((tag) => tag.name)
                    .filter(Boolean);
                if (savedTags.length > 0) setTagNames(savedTags);
            } else {
                const saved = await fetchProjectBySlug(target.uid);
                if (saved.name) setTitle(saved.name);
                if (saved.description) setBody(saved.description);
                if (saved.due_date_at) {
                    setDueDate(String(saved.due_date_at).slice(0, 10));
                }
                setProjectUid('');
                const savedTags = (
                    saved.tags ||
                    (saved as { Tags?: Tag[] }).Tags ||
                    []
                )
                    .map((tag) => tag.name)
                    .filter(Boolean);
                if (savedTags.length > 0) setTagNames(savedTags);
            }
        } catch (hydrationError) {
            console.error(
                'Failed to load the existing conversion target:',
                hydrationError
            );
        }
    };

    useEffect(() => {
        let cancelled = false;
        setLoadingAnalysis(true);
        setError(item.last_conversion_error || null);

        const existingTarget =
            existingTargetKind && item.target_uid
                ? {
                      kind: existingTargetKind,
                      uid: item.target_uid,
                  }
                : null;

        // Notes have no due date: ask the parser not to remove date words so
        // they remain visible/editable in the note text, as documented.
        analyzeInboxText(item.content || '', {
            referenceDate: item.created_at,
            parseDates: kind !== 'note',
        })
            .then(async (result) => {
                if (cancelled) return;
                setAnalysis(result);
                const cleaned =
                    result.cleaned_content?.trim() || item.content || '';
                const { title: firstLine, body: remainingLines } =
                    splitTitleAndBody(cleaned);
                setTitle(firstLine || cleaned.slice(0, 120));
                setBody(kind === 'note' ? cleaned : remainingLines);
                setDueDate(result.parsed_due_date || '');
                setTagNames(result.parsed_tags || []);

                const parsedProject = result.parsed_projects?.[0];
                const matchingProject = parsedProject
                    ? projects.find(
                          (project) =>
                              project.name.toLowerCase() ===
                              parsedProject.toLowerCase()
                      )
                    : undefined;
                setProjectUid(
                    matchingProject?.uid ||
                        (kind !== 'project' ? getFocus()?.project_uid : '') ||
                        ''
                );

                if (existingTarget && !cancelled) {
                    await hydrateExistingTarget(existingTarget);
                }
            })
            .catch((analysisError) => {
                if (cancelled) return;
                console.error(
                    'Failed to analyze conversion preview:',
                    analysisError
                );
                const fallback = item.content || '';
                const { title: firstLine, body: remainingLines } =
                    splitTitleAndBody(fallback);
                setTitle(firstLine);
                setBody(kind === 'note' ? fallback : remainingLines);
                setTagNames([]);
                setError(
                    t(
                        'inbox.analysisFailed',
                        'Text analysis failed; you can still edit and publish.'
                    )
                );
            })
            .finally(() => {
                if (!cancelled) setLoadingAnalysis(false);
            });

        return () => {
            cancelled = true;
        };
        // Re-run when the destination changes so date handling matches the
        // target type. The preview's editable fields are initialized then.
        // projects are deliberately read when the preview opens/changes kind.
    }, [kind, item.uid, item.created_at]);

    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape' && phase !== 'publishing') {
                event.preventDefault();
                onClose();
            }
        };
        document.addEventListener('keydown', handleKeyDown);
        return () => document.removeEventListener('keydown', handleKeyDown);
    }, [onClose, phase]);

    const addTag = (rawName?: string) => {
        const name = (rawName ?? tagInput).trim().replace(/^#+/, '');
        if (!name) return;
        setTagNames((previous) =>
            previous.some((tag) => tag.toLowerCase() === name.toLowerCase())
                ? previous
                : [...previous, name]
        );
        setTagInput('');
    };

    const removeTag = (name: string) => {
        setTagNames((previous) =>
            previous.filter((tag) => tag.toLowerCase() !== name.toLowerCase())
        );
    };

    const promoteUnknownHash = (raw: string, name: string) => {
        addTag(name);
        setTitle((previous) =>
            previous
                .replace(raw, ' ')
                .replace(/\s{2,}/g, ' ')
                .trim()
        );
        setBody((previous) =>
            previous
                .replace(raw, ' ')
                .replace(/\s{2,}/g, ' ')
                .trim()
        );
    };

    const buildTargetPayload = (): Task | Note | Project => {
        const tags = tagObjectsFromNames(tagNames, availableTags);
        const trimmedTitle = title.trim();
        const trimmedBody = body.trim();

        if (kind === 'task') {
            return {
                name: trimmedTitle,
                status: 'not_started',
                priority: null,
                due_date: dueDate || null,
                note: trimmedBody || undefined,
                tags,
                project_uid: projectUid || undefined,
                completed_at: null,
            } as Task;
        }

        if (kind === 'note') {
            return {
                title: trimmedTitle,
                content: trimmedBody || trimmedTitle,
                tags,
                project_uid: projectUid || undefined,
            } as Note;
        }

        return {
            name: trimmedTitle,
            description: trimmedBody,
            status: 'planned',
            tags,
            due_date_at: dueDate || null,
        } as Project;
    };

    const updateExistingTarget = async (target: {
        kind: InboxConversionKind;
        uid: string;
    }) => {
        const payload = buildTargetPayload();
        if (target.kind === 'task') {
            await updateTask(target.uid, payload as Partial<Task>);
        } else if (target.kind === 'note') {
            await updateNote(target.uid, payload as Note);
        } else {
            await updateProject(target.uid, payload as Partial<Project>);
        }
    };

    const publish = async () => {
        if (!title.trim() || phase === 'publishing') return;
        setPhase('publishing');
        setError(null);
        let target = createdTarget;

        try {
            if (!target) {
                const payload = buildTargetPayload();
                if (kind === 'task') {
                    const created = await createTask(payload as Task);
                    target = { kind, uid: created.uid as string };
                } else if (kind === 'note') {
                    const created = await createNote(payload as Note);
                    target = { kind, uid: created.uid as string };
                } else {
                    const created = await createProject(payload as Project);
                    target = { kind, uid: created.uid as string };
                }
                setCreatedTarget(target);
            } else if (phase === 'partial') {
                // The first attempt already created the target. Save the
                // user's revisions against that same row instead of making a
                // duplicate task/note/project.
                await updateExistingTarget(target);
            }

            const result = await processInboxItemWithStore(itemUid, {
                [`${target.kind}_uid`]: target.uid,
            } as any);
            setCurrentItem(result);
            setConversionResult(result);

            const remainingFailures = result.conversion?.move?.failed || [];
            if (result.status !== 'processed' || remainingFailures.length > 0) {
                setPhase('partial');
                setError(
                    result.conversion?.last_error ||
                        t(
                            'inbox.conversionPartial',
                            'Some attachments could not move. The inbox item and remaining files are still available.'
                        )
                );
                // The backend appends successfully moved file links to a note.
                // Refresh the editable body so a retry PATCH cannot overwrite
                // those links while moving the remaining files.
                if (target.kind === 'note') {
                    try {
                        const freshNote = await fetchNoteBySlug(target.uid);
                        if (freshNote.content) setBody(freshNote.content);
                        if (freshNote.title) setTitle(freshNote.title);
                    } catch (refreshError) {
                        console.error(
                            'Failed to refresh converted note:',
                            refreshError
                        );
                    }
                }
                onConverted?.(result);
                return;
            }

            setPhase('success');
            setError(null);
            onConverted?.(result);
        } catch (publishError) {
            console.error('Inbox conversion failed:', publishError);
            setError(
                publishError instanceof Error
                    ? publishError.message
                    : t(
                          'inbox.conversionFailed',
                          'Conversion failed. You can revise and try again.'
                      )
            );
            // A target may already exist when the process/move step failed.
            // Keep the dialog in a recoverable state and allow retry.
            setPhase('partial');
            if (target?.kind === 'note') {
                try {
                    const freshNote = await fetchNoteBySlug(target.uid);
                    if (freshNote.content) setBody(freshNote.content);
                } catch (refreshError) {
                    console.error(
                        'Failed to refresh converted note:',
                        refreshError
                    );
                }
            }
        }
    };

    const close = () => {
        if (phase === 'publishing') return;
        onClose();
    };

    const isPartial = phase === 'partial' && Boolean(createdTarget);
    const primaryLabel =
        phase === 'publishing'
            ? t('inbox.publishing', 'Publishing…')
            : isPartial
              ? t('inbox.retryRemaining', 'Save revisions & retry files')
              : t('inbox.confirmConversion', 'Confirm conversion & publish');

    return (
        <div
            className="fixed inset-0 z-[10000] flex items-start justify-center overflow-y-auto bg-gray-950/55 p-3 sm:p-6"
            data-testid="inbox-conversion-preview-backdrop"
            onMouseDown={(event) => {
                if (event.target === event.currentTarget) close();
            }}
        >
            <div
                role="dialog"
                aria-modal="true"
                aria-label={t('inbox.conversionPreview', 'Conversion preview')}
                data-testid="inbox-conversion-preview"
                className="my-auto w-full max-w-3xl rounded-2xl border border-gray-200 bg-white shadow-2xl dark:border-gray-700 dark:bg-gray-900"
            >
                <div className="flex items-start justify-between gap-4 border-b border-gray-200 px-5 py-4 dark:border-gray-800">
                    <div>
                        <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">
                            {t('inbox.conversionPreview', 'Conversion preview')}
                        </h2>
                        <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                            {t(
                                'inbox.conversionPreviewHint',
                                'Check the original, recognized fields and files before publishing.'
                            )}
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={close}
                        data-testid="conversion-close"
                        aria-label={t('common.close', 'Close')}
                        className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700 dark:hover:bg-gray-800 dark:hover:text-gray-200"
                    >
                        <XMarkIcon className="h-5 w-5" />
                    </button>
                </div>

                <div className="max-h-[72vh] space-y-5 overflow-y-auto px-5 py-4">
                    {phase === 'success' && (
                        <div
                            data-testid="conversion-success"
                            className="flex items-start gap-3 rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800 dark:border-green-900/60 dark:bg-green-950/40 dark:text-green-200"
                        >
                            <CheckCircleIcon className="mt-0.5 h-5 w-5 flex-shrink-0" />
                            <div>
                                <p className="font-semibold">
                                    {t(
                                        'inbox.conversionComplete',
                                        'Conversion completed'
                                    )}
                                </p>
                                <p data-testid="conversion-attempts">
                                    {t(
                                        'inbox.processingAttempts',
                                        'Processing attempts: {{count}}',
                                        {
                                            count:
                                                conversionResult?.conversion
                                                    ?.attempts || 1,
                                        }
                                    )}
                                </p>
                            </div>
                        </div>
                    )}

                    {isPartial && (
                        <div
                            data-testid="conversion-partial-alert"
                            className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200"
                        >
                            <ExclamationTriangleIcon className="mt-0.5 h-5 w-5 flex-shrink-0" />
                            <div className="min-w-0">
                                <p className="font-semibold">
                                    {t(
                                        'inbox.conversionPartialTitle',
                                        'Partially completed'
                                    )}
                                </p>
                                <p className="mt-0.5 break-words">
                                    {error ||
                                        t(
                                            'inbox.conversionPartial',
                                            'Some attachments could not move.'
                                        )}
                                </p>
                                {createdTarget && (
                                    <p className="mt-1 text-xs">
                                        {KIND_LABELS[createdTarget.kind]}:{' '}
                                        <span data-testid="conversion-target-uid">
                                            {createdTarget.uid}
                                        </span>{' '}
                                        ·{' '}
                                        {t(
                                            'inbox.remainingFiles',
                                            '{{count}} file(s) remain in Inbox',
                                            {
                                                count:
                                                    failedAttachments.length ||
                                                    attachments.length,
                                            }
                                        )}
                                    </p>
                                )}
                            </div>
                        </div>
                    )}

                    {error && phase !== 'partial' && (
                        <div
                            data-testid="conversion-error"
                            className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200"
                        >
                            {error}
                        </div>
                    )}

                    {/* Original text and recognition audit */}
                    <section className="grid gap-3 md:grid-cols-2">
                        <div>
                            <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
                                {t('inbox.originalText', 'Original item')}
                            </h3>
                            <pre
                                data-testid="conversion-original"
                                className="max-h-44 overflow-auto whitespace-pre-wrap break-words rounded-xl border border-gray-200 bg-gray-50 p-3 text-sm leading-relaxed text-gray-800 dark:border-gray-800 dark:bg-gray-950/40 dark:text-gray-200"
                            >
                                {currentItem.content || item.content}
                            </pre>
                        </div>
                        <div>
                            <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
                                {t(
                                    'inbox.recognizedResult',
                                    'Recognized result'
                                )}
                            </h3>
                            <div className="space-y-2 rounded-xl border border-gray-200 p-3 text-sm dark:border-gray-800">
                                {loadingAnalysis ? (
                                    <span className="text-gray-400">
                                        {t('common.loading', 'Loading…')}
                                    </span>
                                ) : (
                                    <>
                                        <div
                                            className="flex flex-wrap gap-1.5"
                                            data-testid="conversion-recognized-tags"
                                        >
                                            {(analysis?.parsed_tags || [])
                                                .length === 0 && (
                                                <span className="text-xs text-gray-400">
                                                    {t(
                                                        'inbox.noTagsRecognized',
                                                        'No valid tags recognized'
                                                    )}
                                                </span>
                                            )}
                                            {(analysis?.parsed_tags || []).map(
                                                (tag) => (
                                                    <span
                                                        key={tag}
                                                        className="rounded-full bg-blue-100 px-2 py-0.5 text-[11px] font-semibold text-blue-700 dark:bg-blue-400/10 dark:text-blue-300"
                                                    >
                                                        #{tag}
                                                    </span>
                                                )
                                            )}
                                        </div>
                                        <p className="text-xs text-gray-500 dark:text-gray-400">
                                            {t('inbox.recognizedDate', 'Date:')}{' '}
                                            <span data-testid="conversion-recognized-date">
                                                {analysis?.parsed_due_date ||
                                                    t('common.none', 'none')}
                                            </span>
                                        </p>
                                        {unknownHashTokens.length > 0 && (
                                            <div
                                                data-testid="conversion-unknown-hashes"
                                                className="space-y-1.5 rounded-lg border border-dashed border-amber-300 bg-amber-50/60 p-2 dark:border-amber-800/70 dark:bg-amber-950/20"
                                            >
                                                <p className="text-[11px] font-semibold text-amber-800 dark:text-amber-200">
                                                    {t(
                                                        'inbox.unrecognizedHashesKept',
                                                        'Unrecognized #words stay as plain text unless promoted:'
                                                    )}
                                                </p>
                                                {unknownHashTokens.map(
                                                    (token) => (
                                                        <div
                                                            key={token.raw}
                                                            className="flex items-center justify-between gap-2"
                                                            data-testid={`unknown-hash-${token.name}`}
                                                        >
                                                            <span className="font-mono text-xs text-amber-900 dark:text-amber-100">
                                                                {token.raw}
                                                            </span>
                                                            <button
                                                                type="button"
                                                                data-testid={`promote-unknown-hash-${token.name}`}
                                                                onClick={() =>
                                                                    promoteUnknownHash(
                                                                        token.raw,
                                                                        token.name
                                                                    )
                                                                }
                                                                className="rounded-md bg-amber-200/80 px-2 py-0.5 text-[11px] font-semibold text-amber-950 hover:bg-amber-300 dark:bg-amber-400/20 dark:text-amber-100 dark:hover:bg-amber-400/30"
                                                            >
                                                                {t(
                                                                    'inbox.promoteAsTag',
                                                                    'Use as tag'
                                                                )}
                                                            </button>
                                                        </div>
                                                    )
                                                )}
                                            </div>
                                        )}
                                    </>
                                )}
                            </div>
                        </div>
                    </section>

                    {/* Editable conversion plan */}
                    <section className="space-y-4">
                        <fieldset>
                            <legend className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
                                {t('inbox.destination', 'Destination')}
                            </legend>
                            <div
                                className="grid grid-cols-3 gap-2"
                                role="radiogroup"
                                aria-label={t(
                                    'inbox.destination',
                                    'Destination'
                                )}
                            >
                                {(
                                    [
                                        'task',
                                        'note',
                                        'project',
                                    ] as InboxConversionKind[]
                                ).map((destination) => {
                                    const selected = kind === destination;
                                    const locked = Boolean(createdTarget);
                                    return (
                                        <button
                                            key={destination}
                                            type="button"
                                            role="radio"
                                            aria-checked={selected}
                                            data-testid={`conversion-kind-${destination}`}
                                            disabled={locked && !selected}
                                            onClick={() => setKind(destination)}
                                            className={`rounded-xl border px-3 py-2.5 text-sm font-semibold transition-colors ${
                                                selected
                                                    ? 'border-blue-500 bg-blue-50 text-blue-700 ring-2 ring-blue-500/20 dark:border-blue-400 dark:bg-blue-400/10 dark:text-blue-200'
                                                    : 'border-gray-200 text-gray-700 hover:border-gray-300 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-300 dark:hover:bg-gray-800'
                                            } ${
                                                locked && !selected
                                                    ? 'cursor-not-allowed opacity-45'
                                                    : ''
                                            }`}
                                        >
                                            {KIND_LABELS[destination]}
                                        </button>
                                    );
                                })}
                            </div>
                            {createdTarget && (
                                <p className="mt-1 text-[11px] text-gray-400">
                                    {t(
                                        'inbox.targetLockedAfterCreate',
                                        'The target row already exists; revisions update it instead of creating another.'
                                    )}
                                </p>
                            )}
                        </fieldset>

                        <div>
                            <label
                                htmlFor="conversion-title"
                                className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300"
                            >
                                {kind === 'project'
                                    ? t('project.name', 'Project name')
                                    : kind === 'note'
                                      ? t('notes.title', 'Note title')
                                      : t('task.title', 'Task title')}
                            </label>
                            <input
                                id="conversion-title"
                                data-testid="conversion-title-input"
                                value={title}
                                onChange={(event) =>
                                    setTitle(event.target.value)
                                }
                                className="w-full rounded-xl border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 dark:border-gray-700 dark:bg-gray-950/40 dark:text-gray-100"
                                placeholder={t(
                                    'inbox.titlePlaceholder',
                                    'Title'
                                )}
                            />
                        </div>

                        <div>
                            <label
                                htmlFor="conversion-body"
                                className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300"
                            >
                                {kind === 'task'
                                    ? t('task.notes', 'Notes')
                                    : kind === 'project'
                                      ? t('project.description', 'Description')
                                      : t('notes.content', 'Content')}
                            </label>
                            <textarea
                                id="conversion-body"
                                data-testid="conversion-body-input"
                                value={body}
                                onChange={(event) =>
                                    setBody(event.target.value)
                                }
                                rows={kind === 'note' ? 6 : 4}
                                className="w-full resize-y rounded-xl border border-gray-300 bg-white px-3 py-2 text-sm leading-relaxed text-gray-900 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 dark:border-gray-700 dark:bg-gray-950/40 dark:text-gray-100"
                            />
                        </div>

                        <div className="grid gap-4 sm:grid-cols-2">
                            {(kind === 'task' || kind === 'project') && (
                                <div>
                                    <label
                                        htmlFor="conversion-due-date"
                                        className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300"
                                    >
                                        {kind === 'task'
                                            ? t('task.dueDate', 'Due date')
                                            : t('project.dueDate', 'Due date')}
                                    </label>
                                    <input
                                        id="conversion-due-date"
                                        type="date"
                                        data-testid="conversion-due-date-input"
                                        value={dueDate}
                                        onChange={(event) =>
                                            setDueDate(event.target.value)
                                        }
                                        className="w-full rounded-xl border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 dark:border-gray-700 dark:bg-gray-950/40 dark:text-gray-100"
                                    />
                                </div>
                            )}

                            {kind !== 'project' && (
                                <div>
                                    <label
                                        htmlFor="conversion-project"
                                        className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300"
                                    >
                                        {t(
                                            'inbox.targetProject',
                                            'Target project'
                                        )}
                                    </label>
                                    <select
                                        id="conversion-project"
                                        data-testid="conversion-project-select"
                                        value={projectUid}
                                        onChange={(event) =>
                                            setProjectUid(event.target.value)
                                        }
                                        className="w-full rounded-xl border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 dark:border-gray-700 dark:bg-gray-950/40 dark:text-gray-100"
                                    >
                                        <option value="">
                                            {t('inbox.noProject', 'No project')}
                                        </option>
                                        {projects.map((project) => (
                                            <option
                                                key={project.uid || project.id}
                                                value={project.uid}
                                            >
                                                {project.name}
                                            </option>
                                        ))}
                                    </select>
                                </div>
                            )}
                        </div>

                        <div>
                            <label className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">
                                {t('inbox.conversionTags', 'Tags')}
                            </label>
                            <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-gray-300 px-2 py-2 focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-500/20 dark:border-gray-700 dark:bg-gray-950/40">
                                {tagNames.map((tagName) => (
                                    <span
                                        key={tagName}
                                        data-testid={`conversion-tag-${tagName}`}
                                        className="inline-flex items-center gap-1 rounded-full bg-blue-100 px-2 py-0.5 text-xs font-semibold text-blue-700 dark:bg-blue-400/10 dark:text-blue-300"
                                    >
                                        #{tagName}
                                        <button
                                            type="button"
                                            aria-label={`Remove tag ${tagName}`}
                                            data-testid={`conversion-remove-tag-${tagName}`}
                                            onClick={() => removeTag(tagName)}
                                            className="opacity-60 hover:opacity-100"
                                        >
                                            ×
                                        </button>
                                    </span>
                                ))}
                                <input
                                    value={tagInput}
                                    data-testid="conversion-tag-input"
                                    onChange={(event) =>
                                        setTagInput(event.target.value)
                                    }
                                    onKeyDown={(event) => {
                                        if (
                                            event.key === 'Enter' ||
                                            event.key === ','
                                        ) {
                                            event.preventDefault();
                                            addTag();
                                        }
                                    }}
                                    onBlur={() => tagInput.trim() && addTag()}
                                    placeholder={t(
                                        'inbox.addTagPlaceholder',
                                        'Type a tag and press Enter'
                                    )}
                                    className="min-w-[10rem] flex-1 bg-transparent px-1 py-0.5 text-sm text-gray-900 outline-none dark:text-gray-100"
                                />
                            </div>
                        </div>
                    </section>

                    {/* Files audit */}
                    <section>
                        <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
                            {t('inbox.attachedFiles', 'Attached files')} (
                            {attachments.length})
                        </h3>
                        {attachments.length === 0 ? (
                            <p className="rounded-xl border border-dashed border-gray-300 px-3 py-3 text-xs text-gray-400 dark:border-gray-700">
                                {t('inbox.noAttachments', 'No attached files.')}
                            </p>
                        ) : (
                            <ul
                                data-testid="conversion-attachments"
                                className="space-y-1.5"
                            >
                                {attachments.map((attachment) => {
                                    const failed = failedUidSet.has(
                                        attachment.uid
                                    );
                                    return (
                                        <li
                                            key={attachment.uid}
                                            data-testid={`conversion-attachment-${attachment.uid}`}
                                            className={`flex items-center justify-between gap-3 rounded-xl border px-3 py-2 text-sm ${
                                                failed
                                                    ? 'border-amber-300 bg-amber-50 dark:border-amber-800/70 dark:bg-amber-950/20'
                                                    : 'border-gray-200 bg-gray-50 dark:border-gray-800 dark:bg-gray-950/30'
                                            }`}
                                        >
                                            <a
                                                href={getInboxAttachmentDownloadUrl(
                                                    itemUid,
                                                    attachment.uid
                                                )}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className="min-w-0 truncate text-blue-600 hover:underline dark:text-blue-400"
                                                title={
                                                    attachment.original_filename
                                                }
                                            >
                                                {attachment.original_filename}
                                            </a>
                                            <span className="flex-shrink-0 text-[11px] text-gray-500 dark:text-gray-400">
                                                {failed
                                                    ? t(
                                                          'inbox.stillInInbox',
                                                          'still in Inbox'
                                                      )
                                                    : t(
                                                          'inbox.readyToMove',
                                                          'will move'
                                                      )}
                                            </span>
                                        </li>
                                    );
                                })}
                            </ul>
                        )}
                        {movedAttachments.length > 0 && (
                            <p
                                data-testid="conversion-moved-files"
                                className="mt-2 text-xs text-green-700 dark:text-green-300"
                            >
                                {t(
                                    'inbox.movedFilesCount',
                                    '{{count}} file(s) already on target',
                                    {
                                        count: movedAttachments.length,
                                    }
                                )}
                            </p>
                        )}
                    </section>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-200 px-5 py-4 dark:border-gray-800">
                    <div className="text-[11px] text-gray-400 dark:text-gray-500">
                        {t(
                            'inbox.previewConsentNote',
                            'Nothing is published until you confirm. Partial moves remain retryable.'
                        )}
                    </div>
                    <div className="flex items-center gap-2">
                        {phase === 'success' &&
                            createdTarget &&
                            onOpenTarget && (
                                <button
                                    type="button"
                                    data-testid="conversion-open-target"
                                    onClick={() => onOpenTarget(createdTarget)}
                                    className="rounded-xl border border-purple-300 px-4 py-2 text-sm font-semibold text-purple-700 hover:bg-purple-50 dark:border-purple-800 dark:text-purple-200 dark:hover:bg-purple-950/40"
                                >
                                    {t('inbox.openTarget', 'Open target')}
                                </button>
                            )}
                        <button
                            type="button"
                            data-testid="conversion-cancel"
                            onClick={close}
                            disabled={phase === 'publishing'}
                            className="rounded-xl border border-gray-300 px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50 dark:border-gray-700 dark:text-gray-200 dark:hover:bg-gray-800"
                        >
                            {phase === 'success'
                                ? t('common.done', 'Done')
                                : t('common.cancel', 'Cancel')}
                        </button>
                        {phase !== 'success' && (
                            <button
                                type="button"
                                data-testid="conversion-confirm"
                                onClick={() => void publish()}
                                disabled={
                                    phase === 'publishing' ||
                                    !title.trim() ||
                                    loadingAnalysis
                                }
                                className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-5 py-2 text-sm font-semibold text-white shadow-sm hover:bg-blue-700 disabled:cursor-not-allowed opacity-100 disabled:opacity-50"
                            >
                                {phase === 'publishing' && (
                                    <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />
                                )}
                                {primaryLabel}
                            </button>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
};

export default InboxConversionPreview;
