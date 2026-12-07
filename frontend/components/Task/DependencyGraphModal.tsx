import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import {
    ArrowPathIcon,
    ExclamationTriangleIcon,
    XMarkIcon,
} from '@heroicons/react/24/outline';
import type { DependencyGraphResponse } from '../../entities/Task';
import { fetchDependencyGraph } from '../../utils/tasksService';
import { openTaskPanel } from '../../store/taskPanelStore';
import {
    getStatusString,
    getStatusLabel,
    isTaskCompleted,
} from '../../constants/taskStatus';
import {
    GRAPH_PADDING,
    NODE_HEIGHT,
    NODE_WIDTH,
    layoutDependencyGraph,
} from './dependencyGraphLayout';

interface DependencyGraphModalProps {
    taskUid: string;
    refreshKey?: number;
    onClose: () => void;
}

const DependencyGraphModal: React.FC<DependencyGraphModalProps> = ({
    taskUid,
    refreshKey = 0,
    onClose,
}) => {
    const { t } = useTranslation();
    const [graph, setGraph] = useState<DependencyGraphResponse | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    const load = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            setGraph(await fetchDependencyGraph(taskUid));
        } catch (loadError) {
            console.error('Error loading dependency graph:', loadError);
            setError(
                (loadError as Error).message ||
                    t('relations.graphError', 'Could not load the dependency graph.')
            );
        } finally {
            setLoading(false);
        }
    }, [taskUid, t]);

    useEffect(() => {
        void load();
    }, [load, refreshKey]);

    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') onClose();
        };
        document.addEventListener('keydown', onKeyDown);
        return () => document.removeEventListener('keydown', onKeyDown);
    }, [onClose]);

    const cycleKeys = useMemo(
        () =>
            graph?.cycle.detected
                ? graph.cycle.nodes
                      .map((node) => node.uid || String(node.id || ''))
                      .filter(Boolean)
                : [],
        [graph]
    );

    const layout = useMemo(
        () =>
            graph
                ? layoutDependencyGraph(
                      graph.nodes,
                      graph.edges,
                      cycleKeys
                  )
                : null,
        [graph, cycleKeys]
    );

    const openNode = (uid: string) => {
        onClose();
        openTaskPanel(uid);
    };

    return createPortal(
        <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
            data-testid="dependency-graph-modal"
            onClick={onClose}
            role="presentation"
        >
            <div
                className="flex max-h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl dark:bg-gray-900"
                onClick={(event) => event.stopPropagation()}
                role="dialog"
                aria-modal="true"
                aria-label={t('relations.graphTitle', 'Dependency graph')}
            >
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-200 px-5 py-4 dark:border-gray-800">
                    <div className="min-w-0">
                        <h2 className="text-base font-semibold text-gray-900 dark:text-gray-100">
                            {t('relations.graphTitle', 'Dependency graph')}
                        </h2>
                        {graph && (
                            <p className="mt-0.5 truncate text-xs text-gray-500 dark:text-gray-400">
                                {t(
                                    'relations.graphSummary',
                                    '{{nodes}} tasks · {{edges}} blocking links · {{layers}} layers',
                                    {
                                        nodes: graph.summary.node_count,
                                        edges: graph.summary.edge_count,
                                        layers: layout?.layers || 0,
                                    }
                                )}
                            </p>
                        )}
                    </div>
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={() => void load()}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-gray-100 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700"
                            data-testid="dependency-graph-refresh"
                        >
                            <ArrowPathIcon
                                className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`}
                            />
                            {t('relations.graphRefresh', 'Refresh')}
                        </button>
                        <button
                            type="button"
                            onClick={onClose}
                            aria-label={t('relations.graphClose', 'Close graph')}
                            className="rounded-lg p-2 text-gray-500 hover:bg-gray-100 hover:text-gray-900 dark:hover:bg-gray-800 dark:hover:text-gray-100"
                            data-testid="dependency-graph-close"
                        >
                            <XMarkIcon className="h-5 w-5" />
                        </button>
                    </div>
                </div>

                <div className="border-b border-gray-200 px-5 py-2.5 text-xs dark:border-gray-800">
                    {graph?.cycle.detected && (
                        <div
                            className="mb-1 flex items-start gap-2 font-medium text-red-600 dark:text-red-400"
                            data-testid="dependency-graph-cycle-warning"
                        >
                            <ExclamationTriangleIcon className="mt-0.5 h-4 w-4 flex-shrink-0" />
                            <span>
                                {t(
                                    'relations.graphCycle',
                                    'A circular blocking chain is present. Remove one blocking link to restore an executable order.'
                                )}
                            </span>
                        </div>
                    )}
                    {graph && graph.summary.hidden_relation_count > 0 && (
                        <div className="mb-1 flex items-start gap-2 text-amber-700 dark:text-amber-300">
                            <ExclamationTriangleIcon className="mt-0.5 h-4 w-4 flex-shrink-0" />
                            <span>
                                {t(
                                    'relations.graphHidden',
                                    '{{count}} direct link(s) point to tasks that are no longer readable. Their relation IDs can still be removed from the Relations card.',
                                    { count: graph.summary.hidden_relation_count }
                                )}
                            </span>
                        </div>
                    )}
                    {graph && !graph.summary.truncated && (
                        <span className="text-gray-500 dark:text-gray-400">
                            {t(
                                'relations.graphFullChain',
                                'The full connected chain and all paths are shown; traversal has no depth cap.'
                            )}
                        </span>
                    )}
                    {error && (
                        <span className="font-medium text-red-600 dark:text-red-400">
                            {error}
                        </span>
                    )}
                </div>

                <div
                    className="min-h-[260px] flex-1 overflow-auto bg-gray-50/60 p-0 dark:bg-gray-950/30"
                    data-testid="dependency-graph-canvas"
                >
                    {loading && !graph ? (
                        <div className="flex h-64 items-center justify-center text-sm text-gray-500">
                            {t('relations.graphLoading', 'Loading dependency graph…')}
                        </div>
                    ) : error && !graph ? (
                        <div className="flex h-64 items-center justify-center px-6 text-center text-sm text-red-600 dark:text-red-400">
                            {error}
                        </div>
                    ) : layout ? (
                        <div
                            className="relative"
                            style={{
                                width: layout.width + GRAPH_PADDING,
                                height: layout.height + GRAPH_PADDING,
                            }}
                        >
                            <svg
                                className="pointer-events-none absolute left-0 top-0"
                                width={layout.width + GRAPH_PADDING}
                                height={layout.height + GRAPH_PADDING}
                                aria-hidden="true"
                            >
                                <defs>
                                    <marker
                                        id="dependency-graph-arrow"
                                        viewBox="0 0 6 8"
                                        refX="5"
                                        refY="4"
                                        markerWidth="7"
                                        markerHeight="9"
                                        orient="auto"
                                    >
                                        <path d="M0 0 L6 4 L0 8 z" fill="#94a3b8" />
                                    </marker>
                                    <marker
                                        id="dependency-graph-arrow-cycle"
                                        viewBox="0 0 6 8"
                                        refX="5"
                                        refY="4"
                                        markerWidth="7"
                                        markerHeight="9"
                                        orient="auto"
                                    >
                                        <path d="M0 0 L6 4 L0 8 z" fill="#dc2626" />
                                    </marker>
                                </defs>
                                {layout.edges.map((edge) => (
                                    <path
                                        key={edge.uid}
                                        d={edge.d}
                                        fill="none"
                                        stroke={edge.cycle ? '#dc2626' : '#94a3b8'}
                                        strokeWidth={edge.cycle ? 2.5 : 1.75}
                                        markerEnd={`url(#${
                                            edge.cycle
                                                ? 'dependency-graph-arrow-cycle'
                                                : 'dependency-graph-arrow'
                                        })`}
                                    />
                                ))}
                            </svg>

                            {layout.nodes.map((node) => {
                                const resolved = isTaskCompleted(node.status);
                                const blocked = !!node.is_blocked && !resolved;
                                const ring = node.cycle
                                    ? 'ring-2 ring-red-500'
                                    : blocked
                                      ? 'ring-2 ring-amber-400'
                                      : node.executable
                                        ? 'ring-1 ring-emerald-300 dark:ring-emerald-700'
                                        : 'ring-1 ring-gray-200 dark:ring-gray-700';
                                return (
                                    <button
                                        key={node.uid}
                                        type="button"
                                        onClick={() => openNode(node.uid)}
                                        data-testid={`dependency-graph-node-${node.uid}`}
                                        title={`${node.name} · ${t(
                                            `status.${getStatusString(node.status)}`,
                                            getStatusLabel(node.status)
                                        )}`}
                                        className={`absolute flex flex-col justify-center overflow-hidden rounded-xl bg-white px-3 text-left shadow-sm transition hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:bg-gray-900 ${ring}`}
                                        style={{
                                            left: node.x,
                                            top: node.y,
                                            width: NODE_WIDTH,
                                            height: NODE_HEIGHT,
                                        }}
                                    >
                                        <span
                                            className={`truncate text-sm font-semibold ${
                                                resolved
                                                    ? 'text-gray-400 line-through dark:text-gray-500'
                                                    : 'text-gray-900 dark:text-gray-100'
                                            }`}
                                        >
                                            {node.name}
                                        </span>
                                        <span className="mt-0.5 flex items-center gap-1.5 truncate text-[11px] text-gray-500 dark:text-gray-400">
                                            {blocked && (
                                                <span className="inline-flex items-center rounded-full bg-amber-100 px-1.5 py-0.5 font-medium text-amber-800 dark:bg-amber-900/40 dark:text-amber-200">
                                                    {t('relations.graphNodeBlocked', 'Blocked')}
                                                    {node.blocked_by_count
                                                        ? ` · ${node.blocked_by_count}`
                                                        : ''}
                                                </span>
                                            )}
                                            {resolved && (
                                                <span className="inline-flex items-center rounded-full bg-gray-100 px-1.5 py-0.5 font-medium text-gray-500 dark:bg-gray-800 dark:text-gray-400">
                                                    {t('relations.graphNodeResolved', 'Resolved')}
                                                </span>
                                            )}
                                            {!blocked && !resolved && node.executable && (
                                                <span className="inline-flex items-center rounded-full bg-emerald-100 px-1.5 py-0.5 font-medium text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200">
                                                    {t('relations.graphNodeReady', 'Ready')}
                                                </span>
                                            )}
                                            <span className="truncate">
                                                {t(
                                                    `status.${getStatusString(node.status)}`,
                                                    getStatusLabel(node.status)
                                                )}
                                            </span>
                                        </span>
                                    </button>
                                );
                            })}
                        </div>
                    ) : (
                        <div className="flex h-64 items-center justify-center text-sm text-gray-500">
                            {t('relations.graphNoNodes', 'No blocking relations yet.')}
                        </div>
                    )}
                </div>

                <div className="flex flex-wrap items-center gap-4 border-t border-gray-200 px-5 py-3 text-xs text-gray-500 dark:border-gray-800 dark:text-gray-400">
                    <span className="flex items-center gap-1.5">
                        <span className="h-0.5 w-6 bg-slate-400" />
                        {t('relations.graphLegendBlocks', 'Blocks')}
                    </span>
                    <span className="flex items-center gap-1.5">
                        <span className="h-2.5 w-2.5 rounded-full bg-amber-400" />
                        {t('relations.graphNodeBlocked', 'Blocked')}
                    </span>
                    <span className="flex items-center gap-1.5">
                        <span className="h-2.5 w-2.5 rounded-full bg-emerald-400" />
                        {t('relations.graphNodeReady', 'Ready')}
                    </span>
                    <span className="ml-auto">
                        {t('relations.graphClickNode', 'Click a task to open its details.')}
                    </span>
                </div>
            </div>
        </div>,
        document.body
    );
};

export default DependencyGraphModal;
