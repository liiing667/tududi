import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import DailyReportsCard from '../DailyReportsCard';
import {
    listDailyReports,
    recoverDailyReport,
    recoverDailyReportDate,
} from '../../../../utils/dailyReportsService';
import {
    retryWebhookDelivery,
    updateWebhook,
} from '../../../../utils/webhooksService';

jest.mock('../../../../utils/dailyReportsService', () => ({
    listDailyReports: jest.fn(),
    recoverDailyReport: jest.fn(),
    recoverDailyReportDate: jest.fn(),
}));

jest.mock('../../../../utils/webhooksService', () => ({
    retryWebhookDelivery: jest.fn(),
    updateWebhook: jest.fn(),
}));

const mockList = listDailyReports as jest.Mock;
const mockRecover = recoverDailyReport as jest.Mock;
const mockRecoverDate = recoverDailyReportDate as jest.Mock;
const mockRetry = retryWebhookDelivery as jest.Mock;
const mockUpdate = updateWebhook as jest.Mock;

const timeline = {
    timezone: 'Asia/Shanghai',
    today: '2026-12-08',
    days: 14,
    reports: [
        {
            uid: 'report-event-1',
            event_uid: 'report-event-1',
            report_date: '2026-12-08',
            timezone: 'Asia/Shanghai',
            kind: 'daily_summary',
            assembly_status: 'ready',
            assembly_attempts: 1,
            assembly_error: null,
            title: null,
            summary_excerpt: 'Today: 1 due',
            generated_at: '2026-12-08T01:00:00.000Z',
            created_at: '2026-12-08T01:00:00.000Z',
            updated_at: '2026-12-08T01:00:00.000Z',
            state: 'pending_delivery',
            delivery_state: 'partial_failed',
            recipient_count: 2,
            confirmed_count: 1,
            pending_count: 0,
            failed_count: 1,
            recipients: [
                {
                    webhook_uid: 'wh-a',
                    webhook_name: 'Local receiver A',
                    host: 'a.example.com',
                    enabled: true,
                    disabled_reason: null,
                    disabled_at: null,
                    disabled_failure_count: null,
                    failure_count: 0,
                    last_delivery_at: '2026-12-08T01:05:00.000Z',
                    last_delivery_status: 'delivered',
                    delivery_uid: 'dl-a',
                    event_key: 'report-event-1',
                    status: 'delivered',
                    state: 'confirmed',
                    attempts: 1,
                    accepted_attempts: 1,
                    response_status: 200,
                    error: null,
                    created_at: '2026-12-08T01:05:00.000Z',
                    delivered_at: '2026-12-08T01:05:01.000Z',
                    confirmed_at: '2026-12-08T01:05:01.000Z',
                    next_attempt_at: null,
                },
                {
                    webhook_uid: 'wh-b',
                    webhook_name: 'Local receiver B',
                    host: 'b.example.com',
                    enabled: false,
                    disabled_reason: 'failures',
                    disabled_at: '2026-12-08T01:20:00.000Z',
                    disabled_failure_count: 10,
                    failure_count: 10,
                    last_delivery_at: '2026-12-08T01:20:00.000Z',
                    last_delivery_status: 'failed',
                    delivery_uid: 'dl-b',
                    event_key: 'report-event-1',
                    status: 'failed',
                    state: 'failed',
                    attempts: 5,
                    accepted_attempts: 0,
                    response_status: 404,
                    error: 'HTTP 404',
                    created_at: '2026-12-08T01:05:00.000Z',
                    delivered_at: null,
                    confirmed_at: null,
                    next_attempt_at: null,
                },
            ],
        },
    ],
};

describe('DailyReportsCard', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockList.mockResolvedValue(timeline);
        mockRecover.mockResolvedValue(timeline.reports[0]);
        mockRecoverDate.mockResolvedValue(timeline.reports[0]);
        mockRetry.mockResolvedValue({ status: 'delivered' });
        mockUpdate.mockResolvedValue({ uid: 'wh-b', enabled: true });
    });

    it('shows the three accounting states, stable event identity and per-endpoint disable basis', async () => {
        render(<DailyReportsCard />);

        expect(await screen.findByText('2026-12-08')).toBeInTheDocument();
        expect(
            screen.getByTestId('daily-report-status-2026-12-08')
        ).toHaveTextContent('Pending delivery');
        expect(
            screen.getAllByTestId('daily-report-event-id').length
        ).toBeGreaterThan(0);
        expect(screen.getByTestId('daily-report-event-id')).toHaveTextContent(
            'report-event-1'
        );

        fireEvent.click(
            screen.getByRole('button', { name: /delivery details/i })
        );

        await waitFor(() =>
            expect(
                screen.getByTestId('daily-recipient-wh-b')
            ).toBeInTheDocument()
        );
        expect(screen.getByText('Local receiver A')).toBeInTheDocument();
        expect(screen.getByText('Local receiver B')).toBeInTheDocument();
        expect(screen.getByTestId('endpoint-disable-basis')).toHaveTextContent(
            'Auto-disabled after 10 consecutive failures'
        );
        expect(screen.getAllByText('report-event-1')).toHaveLength(3);
    });

    it('recovers one failed delivery and re-enables its endpoint separately', async () => {
        render(<DailyReportsCard />);
        fireEvent.click(
            await screen.findByRole('button', { name: /delivery details/i })
        );

        const retryButtons = await screen.findAllByTestId('retry-delivery');
        fireEvent.click(retryButtons[0]);

        await waitFor(() =>
            expect(mockRetry).toHaveBeenCalledWith('wh-b', 'dl-b')
        );
        expect(await screen.findByRole('status')).toHaveTextContent(
            'same event identity'
        );

        fireEvent.click(
            screen.getByRole('button', { name: /re-enable endpoint/i })
        );
        await waitFor(() =>
            expect(mockUpdate).toHaveBeenCalledWith('wh-b', { enabled: true })
        );
    });

    it('recovers the whole stored report from its record', async () => {
        render(<DailyReportsCard />);
        fireEvent.click(
            await screen.findByRole('button', { name: /recover missed sends/i })
        );
        await waitFor(() =>
            expect(mockRecover).toHaveBeenCalledWith('report-event-1')
        );
        expect(mockRecoverDate).not.toHaveBeenCalled();
    });
});
