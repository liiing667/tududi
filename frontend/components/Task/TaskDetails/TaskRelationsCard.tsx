import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
    CheckIcon,
    ChevronDownIcon,
    PlusCircleIcon,
    XMarkIcon,
    GitBranchIcon,
} from '@heroicons/react/24/outline';
import {
    TaskRelation,
    TaskRelationType,
    HiddenTaskRelation,
    RelationPreview,
} from '../../../entities/Task';
import {
    createTaskRelation,
    deleteTaskRelation,
    fetchTaskRelationBundle,
    previewTaskRelation,
} from '../../../utils/tasksService';
import { searchUniversal } from '../../../utils/searchService';
import {
    isTaskArchived,
    isTaskCancelled,
    isTaskDone,
} from '../../../constants/taskStatus';
import { useToast } from '../../Shared/ToastContext';
import { openTaskPanel } from '../../../store/taskPanelStore';
import DependencyGraphModal from '../DependencyGraphModal';

interface TaskRelationsCardProps {
    taskUid: string;
    onRelationsChange?: () => void;
}

interface SearchHit {
    uid: string;
    name: string;
}

const RELATION_TYPES: TaskRelationType[] = [
    'blocks',
    'blocked_by',
    'related_to',
    'duplicates',
    'duplicated_by',
];

const TaskRelationsCard: React.FC<TaskRelationsCardProps> = ({
    taskUid,
    onRelationsChange,
}) => {
    const { t } = useTranslation();
    const { showErrorToast } = useToast();
    const [relations, setRelations] = useState<TaskRelation[]>([]);
    const [hiddenRelations, setHiddenRelations] = useState<HiddenTaskRelation[]>([]);
    const [adding, setAdding] = useState(false);
    const [type, setType] = useState<TaskRelationType>('blocked_by');
    const [query, setQuery] = useState('');
    const [hits, setHits] = useState<SearchHit[]>([]);
    const [typeOpen, setTypeOpen] = useState(false);
    const typeMenuRef = useRef<HTMLDivElement>(null);
    const [graphOpen, setGraphOpen] = useState(false);
    const [previewTarget, setPreviewTarget] = useState<SearchHit | null>(null);
    const [preview, setPreview] = useState<RelationPreview | null>(null);
    const [previewLoading, setPreviewLoading] = useState(false);
    const [submitting, setSubmitting] = useState(false);

    useEffect(() => {
        if (!typeOpen) return;
        const onMouseDown = (e: MouseEvent) => {
            if (!typeMenuRef.current?.contains(e.target as Node)) {
                setTypeOpen(false);
            }
        };
        document.addEventListener('mousedown', onMouseDown);
        return () => document.removeEventListener('mousedown', onMouseDown);
    }, [typeOpen]);

    const typeLabel = (relationType: TaskRelationType): string =>
        ({
            blocks: t('relations.types.blocks', 'Blocks'),
            blocked_by: t('relations.types.blocked_by', 'Blocked by'),
            related_to: t('relations.types.related_to', 'Related to'),
            duplicates: t('relations.types.duplicates', 'Duplicates'),
            duplicated_by: t('relations.types.duplicated_by', 'Duplicated by'),
        })[relationType];

    const load = useCallback(async () => {
        try {
            const bundle = await fetchTaskRelationBundle(taskUid);
            setRelations(bundle.relations);
            setHiddenRelations(bundle.hidden_relations);
        } catch (error) {
            console.error('Error loading task relations:', error);
        }
    }, [taskUid]);

    useEffect(() => {
        void load();
    }, [load]);

    useEffect(() => {
        if (!adding || query.trim().length < 2) {
            setHits([]);
            return;
        }
        let cancelled = false;
        const timer = setTimeout(async () => {
            try {
                const { results } = await searchUniversal({
                    query: query.trim(),
                    filters: ['Task'],
                    limit: 8,
                    status: 'all',
                });
                if (cancelled) return;
                const linked = new Set(relations.map((r) => r.task.uid));
                setHits(
                    results
                        .filter(
                            (r) =>
                                r.uid && r.uid !== taskUid && !linked.has(r.uid)
                        )
                        .map((r) => ({
                            uid: r.uid as string,
                            name: r.name || r.title || '',
                        }))
                );
            } catch {
                if (!cancelled) setHits([]);
            }
        }, 250);
        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [query, adding, relations, taskUid]);

    const closeAdd = () => {
        setTypeOpen(false);
        setAdding(false);
        setQuery('');
        setHits([]);
        setPreviewTarget(null);
        setPreview(null);
        setPreviewLoading(false);
        setSubmitting(false);
    };

    const handleAdd = async (targetUid: string) => {
        setSubmitting(true);
        try {
            await createTaskRelation(taskUid, targetUid, type);
            closeAdd();
            await load();
            onRelationsChange?.();
        } catch (error) {
            showErrorToast(
                (error as Error).message ||
                    t('relations.addFailed', 'Failed to add relation.')
            );
            setSubmitting(false);
        }
    };

    const requestPreview = async (hit: SearchHit) => {
        setPreviewTarget(hit);
        setPreview(null);
        setPreviewLoading(true);
        try {
            setPreview(await previewTaskRelation(taskUid, hit.uid, type));
        } catch (error) {
            showErrorToast(
                (error as Error).message ||
                    t('relations.previewFailed', 'Failed to preview relation.')
            );
            setPreviewTarget(null);
        } finally {
            setPreviewLoading(false);
        }
    };

    const handleRemoveHidden = async (relation: HiddenTaskRelation) => {
        try {
            await deleteTaskRelation(taskUid, relation.uid);
            await load();
            onRelationsChange?.();
        } catch (error) {
            showErrorToast(
                (error as Error).message ||
                    t('relations.removeFailed', 'Failed to remove relation.')
            );
        }
    };

    const handleRemove = async (relation: TaskRelation) => {
        try {
            await deleteTaskRelation(taskUid, relation.uid, relation.task.uid);
            await load();
            onRelationsChange?.();
        } catch (error) {
            showErrorToast(
                (error as Error).message ||
                    t('relations.removeFailed', 'Failed to remove relation.')
            );
        }
    };

    const grouped = RELATION_TYPES.map((relationType) => ({
        relationType,
        items: relations.filter((r) => r.type === relationType),
    })).filter((group) => group.items.length > 0);

    return (
        <div data-testid="task-relations-card">
            <div className="mb-4 flex items-center justify-between gap-3">
                <h3 className="text-sm font-medium text-gray-700 dark:text-gray-300">
                    {t('relations.title', 'Relations')}
                    {relations.length + hiddenRelations.length > 0 && (
                        <span className="ml-2 text-xs text-gray-400 dark:text-gray-500">
                            ({relations.length + hiddenRelations.length})
                        </span>
                    )}
                </h3>
                <button
                    type="button"
                    onClick={() => setGraphOpen(true)}
                    data-testid="open-dependency-graph"
                    className="inline-flex flex-shrink-0 items-center gap-1.5 rounded-md bg-gray-100 px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700"
                >
                    <GitBranchIcon className="h-4 w-4" />
                    {t('relations.graph', 'Dependency graph')}
                </button>
            </div>

            {hiddenRelations.length > 0 && (
                <div className="mb-3">
                    <div className="text-xs uppercase tracking-wide text-gray-400 dark:text-gray-500 mb-1">
                        {t('relations.hiddenRelations', 'Unavailable links')}
                    </div>
                    <div className="space-y-1">
                        {hiddenRelations.map((relation) => (
                            <div
                                key={relation.uid}
                                className="group flex items-center justify-between py-2 px-4 rounded-lg shadow-sm bg-white dark:bg-gray-900"
                                data-testid="hidden-relation-row"
                            >
                                <span className="truncate text-sm italic text-gray-400 dark:text-gray-500">
                                    {t(
                                        'relations.hiddenTask',
                                        'Hidden task (access revoked)'
                                    )}
                                </span>
                                <button
                                    type="button"
                                    onClick={() =>
                                        void handleRemoveHidden(relation)
                                    }
                                    className="ml-3 p-1 text-gray-400 hover:text-red-500 focus:outline-none"
                                    aria-label={t(
                                        'relations.remove',
                                        'Remove relation'
                                    )}
                                    data-testid="remove-hidden-relation"
                                >
                                    <XMarkIcon className="h-4 w-4" />
                                </button>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {grouped.map(({ relationType, items }) => (
                <div key={relationType} className="mb-3">
                    <div className="text-xs uppercase tracking-wide text-gray-400 dark:text-gray-500 mb-1">
                        {typeLabel(relationType)}
                    </div>
                    <div className="space-y-1">
                        {items.map((relation) => {
                            const resolved =
                                isTaskDone(relation.task.status) ||
                                isTaskArchived(relation.task.status) ||
                                isTaskCancelled(relation.task.status);
                            return (
                                <div
                                    key={relation.uid}
                                    className="group flex items-center justify-between py-2 px-4 rounded-lg shadow-sm bg-white dark:bg-gray-900"
                                >
                                    <button
                                        type="button"
                                        onClick={() =>
                                            openTaskPanel(relation.task.uid)
                                        }
                                        className={`text-sm text-left truncate hover:underline ${
                                            resolved
                                                ? 'text-gray-400 dark:text-gray-500 line-through'
                                                : 'text-gray-900 dark:text-gray-100'
                                        }`}
                                    >
                                        {relation.task.name}
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() =>
                                            void handleRemove(relation)
                                        }
                                        className="ml-3 p-1 text-gray-400 hover:text-red-500 focus:outline-none"
                                        aria-label={t(
                                            'relations.remove',
                                            'Remove relation'
                                        )}
                                    >
                                        <XMarkIcon className="h-4 w-4" />
                                    </button>
                                </div>
                            );
                        })}
                    </div>
                </div>
            ))}

            {adding ? (
                <div className="rounded-lg shadow-sm bg-white dark:bg-gray-900">
                    <div className="flex items-center gap-3 px-3 py-2">
                        <div ref={typeMenuRef} className="relative">
                            <button
                                type="button"
                                onClick={() => setTypeOpen((open) => !open)}
                                aria-haspopup="listbox"
                                aria-expanded={typeOpen}
                                data-testid="task-relation-type"
                                className="inline-flex items-center gap-1.5 rounded-md bg-gray-100 dark:bg-gray-800 px-2.5 py-1.5 text-sm text-gray-900 dark:text-gray-100 hover:bg-gray-200 dark:hover:bg-gray-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                            >
                                <span className="whitespace-nowrap">
                                    {typeLabel(type)}
                                </span>
                                <ChevronDownIcon
                                    className={`h-4 w-4 text-gray-500 dark:text-gray-400 transition-transform ${
                                        typeOpen ? 'rotate-180' : ''
                                    }`}
                                />
                            </button>
                            {typeOpen && (
                                <ul
                                    role="listbox"
                                    className="absolute left-0 top-full z-20 mt-1 min-w-[10rem] rounded-md bg-white dark:bg-gray-800 py-1 shadow-lg ring-1 ring-black/5 dark:ring-white/10"
                                >
                                    {RELATION_TYPES.map((relationType) => (
                                        <li key={relationType}>
                                            <button
                                                type="button"
                                                role="option"
                                                aria-selected={
                                                    relationType === type
                                                }
                                                data-testid={`task-relation-type-${relationType}`}
                                                onClick={() => {
                                                    setType(relationType);
                                                    setTypeOpen(false);
                                                    setPreviewTarget(null);
                                                    setPreview(null);
                                                }}
                                                className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm text-gray-900 dark:text-gray-100 hover:bg-gray-100 dark:hover:bg-gray-700"
                                            >
                                                <span>
                                                    {typeLabel(relationType)}
                                                </span>
                                                {relationType === type && (
                                                    <CheckIcon className="h-4 w-4 text-blue-600 dark:text-blue-300" />
                                                )}
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>
                        <input
                            autoFocus
                            type="text"
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === 'Escape') closeAdd();
                            }}
                            placeholder={t(
                                'relations.searchPlaceholder',
                                'Search for a task...'
                            )}
                            className="min-w-0 flex-1 bg-transparent text-sm text-gray-900 dark:text-gray-100 placeholder-gray-400 dark:placeholder-gray-600 focus:outline-none focus:ring-0"
                            data-testid="task-relation-search"
                        />
                        <button
                            type="button"
                            onClick={closeAdd}
                            className="text-xs text-gray-500 hover:text-gray-700 dark:hover:text-gray-300"
                        >
                            {t('common.cancel', 'Cancel')}
                        </button>
                    </div>
                    {hits.length > 0 && (
                        <ul className="space-y-0.5 rounded-b-lg bg-gray-50 dark:bg-gray-800/50 px-2 py-2">
                            {hits.map((hit) => (
                                <li key={hit.uid}>
                                    <button
                                        type="button"
                                        onClick={() => void requestPreview(hit)}
                                        className="block w-full truncate rounded-md px-3 py-2 text-left text-sm text-gray-800 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700"
                                    >
                                        {hit.name}
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}

                    {previewTarget && (
                        <div
                            className="border-t border-gray-200 px-3 py-3 dark:border-gray-700"
                            data-testid="relation-preview"
                        >
                            {previewLoading && (
                                <p className="text-sm text-gray-500">
                                    {t('relations.previewLoading', 'Previewing relation…')}
                                </p>
                            )}

                            {!previewLoading && preview && (
                                <>
                                    <div className="flex items-start justify-between gap-3">
                                        <div className="min-w-0">
                                            <p className="text-xs uppercase tracking-wide text-gray-400 dark:text-gray-500">
                                                {typeLabel(type)}
                                            </p>
                                            <p className="truncate text-sm font-medium text-gray-900 dark:text-gray-100">
                                                {previewTarget.name}
                                            </p>
                                        </div>
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setPreviewTarget(null);
                                                setPreview(null);
                                            }}
                                            className="p-1 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
                                            aria-label={t('relations.previewBack', 'Back')}
                                        >
                                            <XMarkIcon className="h-4 w-4" />
                                        </button>
                                    </div>

                                    {preview.conflict && (
                                        <p className="mt-2 rounded-md bg-amber-50 px-2 py-1.5 text-xs text-amber-800 dark:bg-amber-900/30 dark:text-amber-200">
                                            {t('relations.previewConflict', 'This relation already exists.')}
                                        </p>
                                    )}

                                    {preview.would_create_cycle && (
                                        <div
                                            className="mt-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200"
                                            data-testid="relation-preview-cycle"
                                        >
                                            <p className="font-semibold">
                                                {t(
                                                    'relations.previewCycleTitle',
                                                    'This relation would close a cycle'
                                                )}
                                            </p>
                                            <p className="mt-1">
                                                {t(
                                                    'relations.previewCycleMessage',
                                                    'The proposed edge closes a {{edges}}-edge blocking loop. The server will reject the actual change.',
                                                    {
                                                        edges:
                                                            preview.cycle
                                                                .cycle_edge_count ||
                                                            preview.cycle.path.length,
                                                    }
                                                )}
                                            </p>
                                            <details className="mt-1">
                                                <summary className="cursor-pointer underline">
                                                    {t('relations.previewCyclePath', 'Show chain')}
                                                </summary>
                                                <ol className="mt-2 flex max-h-32 flex-wrap gap-1 overflow-auto">
                                                    {preview.cycle.path.map(
                                                        (node, index) => (
                                                            <li key={`${node.uid || node.id}-${index}`}>
                                                                <span className="inline-flex rounded bg-white/70 px-1.5 py-0.5 dark:bg-gray-900/70">
                                                                    {node.accessible
                                                                        ? node.name || node.uid
                                                                        : t(
                                                                              'relations.hiddenTask',
                                                                              'Hidden task'
                                                                          )}
                                                                </span>
                                                                {index <
                                                                    preview.cycle.path.length -
                                                                        1 && (
                                                                    <span className="mx-1 text-red-500">
                                                                        →
                                                                    </span>
                                                                )}
                                                            </li>
                                                        )
                                                    )}
                                                </ol>
                                            </details>
                                        </div>
                                    )}

                                    <p className="mt-2 text-xs text-gray-600 dark:text-gray-300">
                                        {t(
                                            'relations.previewImpact',
                                            'After adding this relation, “{{target}}” has {{count}} open blocker(s).',
                                            {
                                                target: preview.impact.target.name,
                                                count:
                                                    preview.impact.target
                                                        .blocked_by_count_after,
                                            }
                                        )}
                                    </p>

                                    <div className="mt-3 flex justify-end gap-2">
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setPreviewTarget(null);
                                                setPreview(null);
                                            }}
                                            className="rounded-md bg-gray-100 px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700"
                                        >
                                            {t('relations.previewBack', 'Back')}
                                        </button>
                                        <button
                                            type="button"
                                            disabled={
                                                submitting ||
                                                !!preview.conflict
                                            }
                                            onClick={() =>
                                                void handleAdd(previewTarget.uid)
                                            }
                                            data-testid="relation-preview-confirm"
                                            className={`rounded-md px-3 py-1.5 text-xs font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50 ${
                                                preview.would_create_cycle
                                                    ? 'bg-red-600 hover:bg-red-700'
                                                    : 'bg-blue-600 hover:bg-blue-700'
                                            }`}
                                        >
                                            {submitting
                                                ? t('common.saving', 'Saving…')
                                                : preview.would_create_cycle
                                                  ? t(
                                                        'relations.previewTryAnyway',
                                                        'Try to create anyway'
                                                    )
                                                  : t(
                                                        'relations.previewConfirm',
                                                        'Confirm relation'
                                                    )}
                                        </button>
                                    </div>
                                </>
                            )}
                        </div>
                    )}
                </div>
            ) : (
                <button
                    type="button"
                    onClick={() => setAdding(true)}
                    className="flex items-center text-sm text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200"
                    data-testid="task-relation-add"
                >
                    <PlusCircleIcon className="h-5 w-5 mr-2" />
                    {t('relations.add', 'Add relation')}
                </button>
            )}

            {graphOpen && (
                <DependencyGraphModal
                    taskUid={taskUid}
                    onClose={() => setGraphOpen(false)}
                />
            )}
        </div>
    );
};

export default TaskRelationsCard;
