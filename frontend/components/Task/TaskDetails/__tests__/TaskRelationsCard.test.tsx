import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import TaskRelationsCard from '../TaskRelationsCard';
import {
    createTaskRelation,
    deleteTaskRelation,
    fetchTaskRelationBundle,
    previewTaskRelation,
    fetchDependencyGraph,
} from '../../../../utils/tasksService';
import { searchUniversal } from '../../../../utils/searchService';
import { useTaskPanel } from '../../../../store/taskPanelStore';

jest.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (
            _key: string,
            fallback?: string,
            options?: Record<string, unknown>
        ) => {
            let text = fallback || _key;
            if (options) {
                Object.entries(options).forEach(([name, value]) => {
                    text = text.replace(
                        new RegExp(`\\{\\{${name}\\}\\}`, 'g'),
                        String(value)
                    );
                });
            }
            return text;
        },
    }),
}));

jest.mock('react-router-dom', () => ({
    Link: ({ children, to, className }: any) => (
        <a href={to} className={className}>
            {children}
        </a>
    ),
}));

jest.mock('../../../Shared/ToastContext', () => ({
    useToast: () => ({ showErrorToast: jest.fn() }),
}));

jest.mock('../../../../utils/tasksService', () => ({
    fetchTaskRelations: jest.fn(),
    fetchTaskRelationBundle: jest.fn(),
    previewTaskRelation: jest.fn(),
    fetchDependencyGraph: jest.fn(),
    createTaskRelation: jest.fn(),
    deleteTaskRelation: jest.fn(),
}));

jest.mock('../../../../utils/searchService', () => ({
    searchUniversal: jest.fn(),
}));

const mockBundle = fetchTaskRelationBundle as jest.Mock;
const mockPreview = previewTaskRelation as jest.Mock;
const mockGraph = fetchDependencyGraph as jest.Mock;
const mockCreate = createTaskRelation as jest.Mock;
const mockDelete = deleteTaskRelation as jest.Mock;
const mockSearch = searchUniversal as jest.Mock;

const visibleRelations = [
    {
        uid: 'rel-1',
        type: 'blocked_by',
        task: { uid: 'task-b', name: 'Buy paint', status: 0 },
    },
    {
        uid: 'rel-2',
        type: 'related_to',
        task: { uid: 'task-c', name: 'Pick colors', status: 2 },
    },
];

const validPreview = {
    valid: true,
    conflict: null,
    would_create_cycle: false,
    relation: {
        requested_type: 'blocks',
        stored_type: 'blocks',
        from_uid: 'task-a',
        to_uid: 'task-d',
    },
    cycle: { detected: false, path: [], truncated: false },
    impact: {
        target: {
            uid: 'task-d',
            name: 'Hang shelves',
            status: 0,
            blocked_by_count_before: 0,
            blocked_by_count_after: 1,
            is_blocked_before: false,
            is_blocked_after: true,
        },
        source: {
            uid: 'task-a',
            name: 'Original',
            status: 0,
            is_resolved: false,
        },
    },
};

describe('TaskRelationsCard', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockBundle.mockResolvedValue({
            relations: visibleRelations,
            hidden_relations: [],
        });
        mockPreview.mockResolvedValue(validPreview);
        mockGraph.mockResolvedValue({
            focal_uid: 'task-a',
            nodes: [
                { uid: 'task-a', name: 'Original', status: 0, executable: true },
                { uid: 'task-b', name: 'Buy paint', status: 0, is_blocked: true },
            ],
            edges: [{ uid: 'rel-1', from_uid: 'task-b', to_uid: 'task-a' }],
            hidden_relations: [],
            cycle: { detected: false, node_ids: [], nodes: [] },
            summary: {
                node_count: 2,
                edge_count: 1,
                component_node_count: 2,
                hidden_node_count: 0,
                hidden_relation_count: 0,
                cycle_detected: false,
                truncated: false,
                depth_limit: null,
            },
        });
    });

    it('groups relations by type and opens the other task in the side panel', async () => {
        render(<TaskRelationsCard taskUid="task-a" />);

        expect(await screen.findByText('Buy paint')).toBeInTheDocument();
        fireEvent.click(screen.getByText('Buy paint'));
        expect(useTaskPanel.getState().uid).toBe('task-b');
        expect(screen.getByText('Pick colors')).toHaveClass('line-through');
        expect(screen.getByText('(2)')).toBeInTheDocument();
    });

    it('removes a relation and reports the change', async () => {
        const onChange = jest.fn();
        mockDelete.mockResolvedValue(undefined);
        render(
            <TaskRelationsCard taskUid="task-a" onRelationsChange={onChange} />
        );

        await screen.findByText('Buy paint');
        fireEvent.click(screen.getAllByLabelText('Remove relation')[0]);

        await waitFor(() =>
            expect(mockDelete).toHaveBeenCalledWith('task-a', 'rel-1', 'task-b')
        );
        await waitFor(() => expect(onChange).toHaveBeenCalled());
    });

    it('adds a relation from a search result', async () => {
        mockSearch.mockResolvedValue({
            results: [
                { uid: 'task-a', name: 'Itself' },
                { uid: 'task-b', name: 'Already linked' },
                { uid: 'task-d', name: 'Hang shelves' },
            ],
        });
        mockCreate.mockResolvedValue({});
        const onChange = jest.fn();
        render(
            <TaskRelationsCard taskUid="task-a" onRelationsChange={onChange} />
        );

        await screen.findByText('Buy paint');
        fireEvent.click(screen.getByTestId('task-relation-add'));
        fireEvent.click(screen.getByTestId('task-relation-type'));
        fireEvent.click(screen.getByTestId('task-relation-type-blocks'));
        fireEvent.change(screen.getByTestId('task-relation-search'), {
            target: { value: 'shelves' },
        });

        const hit = await screen.findByText('Hang shelves');
        expect(screen.queryByText('Itself')).not.toBeInTheDocument();
        expect(screen.queryByText('Already linked')).not.toBeInTheDocument();

        fireEvent.click(hit);

        const preview = await screen.findByTestId('relation-preview');
        expect(mockPreview).toHaveBeenCalledWith('task-a', 'task-d', 'blocks');
        expect(preview).toHaveTextContent('Hang shelves');
        fireEvent.click(screen.getByTestId('relation-preview-confirm'));

        await waitFor(() =>
            expect(mockCreate).toHaveBeenCalledWith(
                'task-a',
                'task-d',
                'blocks'
            )
        );
        await waitFor(() => expect(onChange).toHaveBeenCalled());
    });

    it('previews a cycle longer than 100 edges and still lets the server reject the attempt', async () => {
        const cyclePath = Array.from({ length: 102 }, (_, index) => ({
            id: index + 1,
            uid: `chain-${index + 1}`,
            name: `Chain task ${index + 1}`,
            status: 0,
            accessible: true,
        }));
        mockPreview.mockResolvedValueOnce({
            ...validPreview,
            valid: false,
            would_create_cycle: true,
            cycle: {
                detected: true,
                path: cyclePath,
                existing_edge_count: 101,
                cycle_edge_count: 102,
                truncated: false,
            },
        });
        mockSearch.mockResolvedValue({
            results: [{ uid: 'task-cycle', name: 'Close long chain' }],
        });
        mockCreate.mockRejectedValueOnce(
            new Error('This would create a circular blocking chain.')
        );

        render(<TaskRelationsCard taskUid="task-a" />);

        await screen.findByText('Buy paint');
        fireEvent.click(screen.getByTestId('task-relation-add'));
        fireEvent.change(screen.getByTestId('task-relation-search'), {
            target: { value: 'close' },
        });
        fireEvent.click(await screen.findByText('Close long chain'));

        const cycleWarning = await screen.findByTestId('relation-preview-cycle');
        expect(cycleWarning).toHaveTextContent('102-edge');
        expect(
            screen.getByTestId('relation-preview-confirm')
        ).toHaveTextContent('Try to create anyway');

        fireEvent.click(screen.getByTestId('relation-preview-confirm'));
        await waitFor(() =>
            expect(mockCreate).toHaveBeenCalledWith(
                'task-a',
                'task-cycle',
                'blocked_by'
            )
        );
        expect(await screen.findByTestId('relation-preview-cycle')).toBeInTheDocument();
    });

    it('removes a direct relation whose other endpoint is no longer readable', async () => {
        mockBundle.mockResolvedValueOnce({
            relations: visibleRelations,
            hidden_relations: [
                {
                    uid: 'rel-hidden',
                    type: 'blocked_by',
                    relation_type: 'blocks',
                    direction: 'incoming',
                    hidden: true,
                },
            ],
        });
        const onChange = jest.fn();
        render(
            <TaskRelationsCard taskUid="task-a" onRelationsChange={onChange} />
        );

        await screen.findByTestId('hidden-relation-row');
        fireEvent.click(screen.getByTestId('remove-hidden-relation'));

        await waitFor(() =>
            expect(mockDelete).toHaveBeenCalledWith('task-a', 'rel-hidden')
        );
        await waitFor(() => expect(onChange).toHaveBeenCalled());
    });

    it('opens the full dependency graph and closes it', async () => {
        render(<TaskRelationsCard taskUid="task-a" />);

        await screen.findByText('Buy paint');
        fireEvent.click(screen.getByTestId('open-dependency-graph'));

        expect(await screen.findByTestId('dependency-graph-modal')).toBeInTheDocument();
        expect(mockGraph).toHaveBeenCalledWith('task-a');
        expect(
            await screen.findByTestId('dependency-graph-node-task-b')
        ).toBeInTheDocument();

        fireEvent.click(screen.getByTestId('dependency-graph-close'));
        await waitFor(() =>
            expect(
                screen.queryByTestId('dependency-graph-modal')
            ).not.toBeInTheDocument()
        );
    });
});
