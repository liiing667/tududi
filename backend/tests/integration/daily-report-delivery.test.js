'use strict';

process.env.TUDUDI_SESSION_SECRET =
    process.env.TUDUDI_SESSION_SECRET || 'daily-report-test-session-secret';

jest.mock('../../modules/caldav/services/safe-request', () => {
    const actual = jest.requireActual(
        '../../modules/caldav/services/safe-request'
    );
    return {
        ...actual,
        safeRequest: jest.fn(),
    };
});

jest.mock('../../modules/webhooks/summary', () => ({
    buildSummary: jest.fn(),
    sendDueSummaries: jest.fn(),
}));

const request = require('supertest');
const moment = require('moment-timezone');
const app = require('../../app');
const { DailyReport, Webhook, WebhookDelivery } = require('../../models');
const { safeRequest } = require('../../modules/caldav/services/safe-request');
const { buildSummary } = require('../../modules/webhooks/summary');
const dispatcher = require('../../modules/webhooks/dispatcher');
const dailyReports = require('../../modules/daily-reports/dailyReportService');
const { createTestUser } = require('../helpers/testUtils');

const NOW = new Date('2026-12-08T01:05:00Z'); // 09:05 in Asia/Shanghai
const DATE = moment.tz(NOW, 'Asia/Shanghai').format('YYYY-MM-DD');

const login = async (user) => {
    const agent = request.agent(app);
    await agent
        .post('/api/login')
        .send({ email: user.email, password: 'password123' });
    return agent;
};

const createDailyWebhook = async (agent, name, url, hour = 9) => {
    const res = await agent.post('/api/webhooks').send({
        name,
        url,
        events: ['daily_summary'],
        summary_hour: hour,
    });
    expect(res.status).toBe(200);
    return res.body;
};

const summaryData = () => ({
    date: DATE,
    timezone: 'Asia/Shanghai',
    overdue: [],
    due_today: [],
    in_progress: [],
});

describe('daily report assembly and delivery ledger', () => {
    let user;
    let agent;

    beforeEach(async () => {
        safeRequest.mockReset();
        safeRequest.mockResolvedValue({ status: 200 });
        buildSummary.mockReset();
        buildSummary.mockResolvedValue({
            text: 'Today: 0 due, 0 overdue, 0 in progress',
            data: summaryData(),
        });

        user = await createTestUser({
            email: `daily_report_${Date.now()}_${Math.random()}@example.com`,
            timezone: 'Asia/Shanghai',
        });
        dispatcher.invalidate(user.id);
        agent = await login(user);
    });

    it('keeps the schedule marker behind assembly and recovers all endpoints with one event identity', async () => {
        const hookA = await createDailyWebhook(
            agent,
            'Local receiver A',
            'https://8.8.8.8/hooks/daily-a'
        );
        const hookB = await createDailyWebhook(
            agent,
            'Local receiver B',
            'https://1.1.1.1/hooks/daily-b'
        );

        // Assembly fails before any report snapshot or delivery exists.
        buildSummary.mockRejectedValue(new Error('assembly storage fault'));
        const failedTick = await dailyReports.processScheduledSummaries({
            now: NOW,
        });
        expect(failedTick.summariesQueued).toBe(0);

        const hooksAfterFailure = await Webhook.findAll({
            where: { user_id: user.id },
            order: [['id', 'ASC']],
        });
        expect(hooksAfterFailure.map((hook) => hook.last_summary_on)).toEqual([
            null,
            null,
        ]);

        const failedTimeline = await agent.get('/api/daily-reports?days=14');
        expect(failedTimeline.status).toBe(200);
        const failedEntry = failedTimeline.body.reports.find(
            (report) => report.report_date === DATE
        );
        expect(failedEntry.state).toBe('generation_failed');
        expect(failedEntry.assembly_error).toContain('assembly storage fault');
        expect(failedEntry.event_uid).toMatch(/^[0-9a-z]{15}$/);

        // Fix the assembly fault and recover from the stored report record.
        buildSummary.mockResolvedValue({
            text: 'Today: 1 due, 0 overdue, 1 in progress',
            data: {
                ...summaryData(),
                due_today: [{ uid: 'task-1', name: 'Write report' }],
                in_progress: [{ uid: 'task-2', name: 'Send it' }],
            },
        });

        const recover = await agent.post(
            `/api/daily-reports/${failedEntry.uid}/recover`
        );
        expect(recover.status).toBe(200);
        expect(recover.body.state).toBe('confirmed');
        expect(recover.body.recipient_count).toBe(2);
        expect(recover.body.confirmed_count).toBe(2);
        expect(
            recover.body.recipients.map((r) => r.webhook_uid).sort()
        ).toEqual([hookA.uid, hookB.uid].sort());

        const report = await DailyReport.findOne({
            where: { user_id: user.id, report_date: DATE },
        });
        expect(report.assembly_status).toBe('ready');
        expect(report.uid).toBe(failedEntry.event_uid);

        const deliveries = await WebhookDelivery.findAll({
            where: { report_id: report.id },
            order: [['webhook_id', 'ASC']],
        });
        expect(deliveries).toHaveLength(2);
        expect(new Set(deliveries.map((d) => d.event_key))).toEqual(
            new Set([report.uid])
        );
        for (const delivery of deliveries) {
            expect(delivery.status).toBe('delivered');
            expect(delivery.confirmed_at).not.toBeNull();
            expect(delivery.accepted_attempts).toBe(1);
            const body = JSON.parse(delivery.payload);
            expect(body.id).toBe(report.uid);
            expect(body.event).toBe('daily_summary');
            expect(body.data.report_uid).toBe(report.uid);
        }

        expect(safeRequest).toHaveBeenCalledTimes(2);
        for (const call of safeRequest.mock.calls) {
            expect(call[0].headers['X-Tududi-Event-Id']).toBe(report.uid);
            expect(JSON.parse(call[0].data).id).toBe(report.uid);
        }

        // The scheduler can now advance the per-endpoint schedule cursors
        // without creating a second report or duplicate delivery.
        const secondTick = await dailyReports.processScheduledSummaries({
            now: NOW,
        });
        expect(secondTick.summariesQueued).toBe(2);
        await Promise.all(hooksAfterFailure.map((hook) => hook.reload()));
        const reloadedHooks = await Webhook.findAll({
            where: { user_id: user.id },
            order: [['id', 'ASC']],
        });
        expect(
            reloadedHooks.every((hook) => hook.last_summary_on === DATE)
        ).toBe(true);
        expect(
            await WebhookDelivery.count({ where: { report_id: report.id } })
        ).toBe(2);

        const timeline = await agent.get('/api/daily-reports?days=14');
        const entry = timeline.body.reports.find(
            (report) => report.report_date === DATE
        );
        expect(entry.state).toBe('confirmed');
        expect(entry.event_uid).toBe(report.uid);
        expect(entry.recipients.every((r) => r.state === 'confirmed')).toBe(
            true
        );
    });

    it('replays the stable event after a successful receiver response but failed receipt commit', async () => {
        const hook = await createDailyWebhook(
            agent,
            'Receipt interruption',
            'https://8.8.8.8/hooks/receipt'
        );
        const reportView = await dailyReports.recoverDate(user.id, DATE, {
            deliver: false,
        });
        const report = await DailyReport.findByPk(
            (await DailyReport.findOne({ where: { uid: reportView.uid } })).id
        );
        const delivery = await WebhookDelivery.findOne({
            where: { report_id: report.id },
            include: [{ model: Webhook, as: 'Webhook' }],
        });

        const originalUpdate = WebhookDelivery.prototype.update;
        let faultUsed = false;
        const updateSpy = jest
            .spyOn(WebhookDelivery.prototype, 'update')
            .mockImplementation(
                async function updateWithFault(values, options) {
                    if (
                        !faultUsed &&
                        values &&
                        values.status === 'delivered' &&
                        this.id === delivery.id
                    ) {
                        faultUsed = true;
                        throw new Error('receipt write interrupted');
                    }
                    return originalUpdate.call(this, values, options);
                }
            );

        const firstResult = await dispatcher.deliver(delivery.id);
        expect(firstResult.status).toBe('sending');
        expect(safeRequest).toHaveBeenCalledTimes(1);
        await delivery.reload();
        expect(delivery.status).toBe('sending');
        expect(delivery.confirmed_at).toBeNull();

        updateSpy.mockRestore();

        const retry = await agent.post(
            `/api/webhooks/${hook.uid}/deliveries/${delivery.uid}/retry`
        );
        expect(retry.status).toBe(200);
        expect(retry.body.status).toBe('delivered');

        await delivery.reload();
        expect(delivery.status).toBe('delivered');
        expect(delivery.confirmed_at).not.toBeNull();
        expect(safeRequest).toHaveBeenCalledTimes(2);

        const firstBody = JSON.parse(safeRequest.mock.calls[0][0].data);
        const secondBody = JSON.parse(safeRequest.mock.calls[1][0].data);
        expect(secondBody.id).toBe(firstBody.id);
        expect(safeRequest.mock.calls[1][0].headers['X-Tududi-Event-Id']).toBe(
            firstBody.id
        );
        expect(
            safeRequest.mock.calls.every(
                (call) => call[0].headers['X-Tududi-Event-Id'] === report.uid
            )
        ).toBe(true);
    });

    it('records concurrent failure thresholds per endpoint without losing the disable basis and keeps another endpoint healthy', async () => {
        const failingHook = await createDailyWebhook(
            agent,
            'Concurrent failures',
            'https://8.8.8.8/hooks/concurrent-fail'
        );
        const healthyHook = await createDailyWebhook(
            agent,
            'Concurrent success',
            'https://1.1.1.1/hooks/concurrent-ok'
        );
        const failingRow = await Webhook.findOne({
            where: { uid: failingHook.uid },
        });
        const healthyRow = await Webhook.findOne({
            where: { uid: healthyHook.uid },
        });

        safeRequest.mockImplementation(async (config) => {
            if (config.url.includes('concurrent-fail')) {
                throw Object.assign(new Error('HTTP 404'), {
                    response: { status: 404 },
                });
            }
            return { status: 200 };
        });

        const now = new Date();
        const failingDeliveries = await WebhookDelivery.bulkCreate(
            Array.from(
                { length: dispatcher.DISABLE_AFTER_FAILURES },
                (_, index) => ({
                    uid: `dl-fail-${Date.now()}-${index}-${Math.random().toString(36).slice(2)}`,
                    event_key: `evt-fail-${index}`,
                    webhook_id: failingRow.id,
                    event: 'daily_summary',
                    payload: JSON.stringify({
                        id: `evt-fail-${index}`,
                        event: 'daily_summary',
                    }),
                    status: 'pending',
                    next_attempt_at: now,
                })
            )
        );
        const healthyDeliveries = await WebhookDelivery.bulkCreate([
            {
                uid: `dl-ok-${Date.now()}-a`,
                event_key: 'evt-ok-a',
                webhook_id: healthyRow.id,
                event: 'daily_summary',
                payload: JSON.stringify({
                    id: 'evt-ok-a',
                    event: 'daily_summary',
                }),
                status: 'pending',
                next_attempt_at: now,
            },
            {
                uid: `dl-ok-${Date.now()}-b`,
                event_key: 'evt-ok-b',
                webhook_id: healthyRow.id,
                event: 'daily_summary',
                payload: JSON.stringify({
                    id: 'evt-ok-b',
                    event: 'daily_summary',
                }),
                status: 'pending',
                next_attempt_at: now,
            },
        ]);

        await Promise.all([
            ...failingDeliveries.map((delivery) =>
                dispatcher.deliver(delivery.id)
            ),
            ...healthyDeliveries.map((delivery) =>
                dispatcher.deliver(delivery.id)
            ),
        ]);

        await failingRow.reload();
        await healthyRow.reload();
        expect(failingRow.failure_count).toBe(
            dispatcher.DISABLE_AFTER_FAILURES
        );
        expect(failingRow.enabled).toBe(false);
        expect(failingRow.disabled_reason).toBe('failures');
        expect(failingRow.disabled_failure_count).toBe(
            dispatcher.DISABLE_AFTER_FAILURES
        );
        expect(failingRow.disabled_at).toBeInstanceOf(Date);

        expect(healthyRow.enabled).toBe(true);
        expect(healthyRow.failure_count).toBe(0);
        expect(healthyRow.disabled_reason).toBeNull();
        expect(healthyRow.last_delivery_status).toBe('delivered');

        const list = await agent.get('/api/webhooks');
        const failingApi = list.body.find((w) => w.uid === failingHook.uid);
        const healthyApi = list.body.find((w) => w.uid === healthyHook.uid);
        expect(failingApi).toMatchObject({
            enabled: false,
            disabled_reason: 'failures',
            disabled_failure_count: dispatcher.DISABLE_AFTER_FAILURES,
            failure_count: dispatcher.DISABLE_AFTER_FAILURES,
        });
        expect(healthyApi).toMatchObject({
            enabled: true,
            failure_count: 0,
            last_delivery_status: 'delivered',
        });
    });
});
