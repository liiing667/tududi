const request = require('supertest');
const app = require('../../app');
const {
    Task,
    RecurringCompletion,
} = require('../../models');
const { createTestUser } = require('../helpers/testUtils');

describe('Recurring occurrence integrity - history write failures and make-up', () => {
    let user, agent;

    beforeEach(async () => {
        user = await createTestUser({
            email: 'integrity@example.com',
            timezone: 'America/New_York',
        });
        agent = request.agent(app);
        await agent.post('/api/login').send({
            email: 'integrity@example.com',
            password: 'password123',
        });
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    const createDailyTask = (dueDate, overrides = {}) =>
        Task.create({
            user_id: user.id,
            name: 'Daily stretch',
            status: Task.STATUS.NOT_STARTED,
            recurrence_type: 'daily',
            recurrence_interval: 1,
            due_date: dueDate,
            ...overrides,
        });

    it('rolls back the due-date move when the history write fails, then succeeds on retry', async () => {
        const due = new Date('2030-05-01T13:00:00.000Z');
        const task = await createDailyTask(due, { due_has_time: true });

        // Fail the first history insert (the connection dropped mid-write),
        // then let subsequent attempts through.
        const createSpy = jest.spyOn(RecurringCompletion, 'create');
        createSpy.mockImplementationOnce(() =>
            Promise.reject(
                Object.assign(new Error('connection reset'), {
                    name: 'SequelizeConnectionError',
                    parent: { code: 'ECONNRESET' },
                })
            )
        );

        const response = await agent
            .patch(`/api/task/${task.uid}`)
            .send({ status: Task.STATUS.DONE });

        expect(response.status).toBe(200);

        // The retry recovered: one history row exists...
        const rows = await RecurringCompletion.findAll({
            where: { task_id: task.id },
        });
        expect(rows).toHaveLength(1);
        expect(rows[0].skipped).toBe(false);
        expect(rows[0].original_due_date.toISOString()).toBe(
            due.toISOString()
        );

        // ...and the task details and the history agree on the next date.
        const details = await agent.get(`/api/task/${task.uid}`);
        expect(details.status).toBe(200);
        expect(details.body.due_date).toBe('2030-05-02');

        const history = await agent.get(
            `/api/task/${task.uid}/recurring-history`
        );
        expect(history.body.occurrences[0].scheduled_for).toBe('2030-05-01');
        expect(history.body.completed_count).toBe(1);

        // The failed attempt left no orphan row behind.
        expect(createSpy).toHaveBeenCalledTimes(2);
    });

    it('does not move the task or double-count when the failure is permanent', async () => {
        const due = new Date('2030-06-01T13:00:00.000Z');
        const task = await createDailyTask(due);

        jest.spyOn(RecurringCompletion, 'create').mockRejectedValue(
            // A plain, non-database error is not retryable.
            new Error('validation rejected the history row')
        );

        const response = await agent
            .patch(`/api/task/${task.uid}`)
            .send({ status: Task.STATUS.DONE });

        expect(response.status).toBe(400);

        await task.reload();
        expect(task.due_date.toISOString()).toBe(due.toISOString());
        expect(task.status).toBe(Task.STATUS.NOT_STARTED);
        expect(
            await RecurringCompletion.count({ where: { task_id: task.id } })
        ).toBe(0);
    });

    it('attributes every completion to its own scheduled occurrence', async () => {
        const due = new Date('2030-07-01T13:00:00.000Z');
        const task = await createDailyTask(due);

        const first = await agent
            .patch(`/api/task/${task.uid}`)
            .send({ status: Task.STATUS.DONE });
        expect(first.status).toBe(200);

        // Simulate the client retrying against a task that already recorded
        // the 2030-07-01 occurrence: the task is now due 2030-07-02.
        await task.reload();
        expect(task.due_date.toISOString().slice(0, 10)).toBe('2030-07-02');

        const second = await agent
            .patch(`/api/task/${task.uid}`)
            .send({ status: Task.STATUS.DONE });
        expect(second.status).toBe(200);

        const rows = await RecurringCompletion.findAll({
            where: { task_id: task.id },
            order: [['id', 'ASC']],
        });
        expect(rows).toHaveLength(2);
        expect(rows.map((r) => r.original_due_date.toISOString().slice(0, 10))).toEqual([
            '2030-07-01',
            '2030-07-02',
        ]);
    });

    it('attributes a late completion as a make-up and keeps skips out of it', async () => {
        const task = await createDailyTask(
            new Date('2030-08-01T23:59:59.999Z')
        );

        // Complete the Aug 1 occurrence on Aug 3: a make-up.
        await RecurringCompletion.create({
            task_id: task.id,
            original_due_date: new Date('2030-08-01T23:59:59.999Z'),
            completed_at: new Date('2030-08-03T15:00:00.000Z'),
            skipped: false,
        });
        // On-time completion of Aug 2.
        await RecurringCompletion.create({
            task_id: task.id,
            original_due_date: new Date('2030-08-02T23:59:59.999Z'),
            completed_at: new Date('2030-08-02T20:00:00.000Z'),
            skipped: false,
        });
        // A skipped occurrence must never be treated as a make-up.
        await RecurringCompletion.create({
            task_id: task.id,
            original_due_date: new Date('2030-08-03T23:59:59.999Z'),
            completed_at: new Date('2030-08-04T12:00:00.000Z'),
            skipped: true,
        });

        const history = await agent.get(
            `/api/task/${task.uid}/recurring-history?limit=100`
        );

        expect(history.status).toBe(200);
        expect(history.body.total).toBe(3);
        expect(history.body.completed_count).toBe(2);
        expect(history.body.skipped_count).toBe(1);
        expect(history.body.made_up_count).toBe(1);

        const byScheduled = Object.fromEntries(
            history.body.occurrences.map((row) => [row.scheduled_for, row])
        );
        expect(byScheduled['2030-08-01'].made_up).toBe(true);
        expect(byScheduled['2030-08-02'].made_up).toBe(false);
        expect(byScheduled['2030-08-03'].made_up).toBe(false);
        expect(byScheduled['2030-08-03'].skipped).toBe(true);
    });

    it('counts completion, skip and make-up consistently after real interactions', async () => {
        const task = await createDailyTask(
            new Date('2030-09-01T23:59:59.999Z')
        );

        // Skip the first occurrence, then complete the next one late.
        await agent.post(`/api/task/${task.uid}/skip-occurrence`);

        await task.reload();
        const secondDue = task.due_date;
        // Pretend the user completes it a day later than scheduled.
        await task.update({
            due_date: new Date(secondDue.getTime() - 24 * 60 * 60 * 1000),
        });
        await agent
            .patch(`/api/task/${task.uid}`)
            .send({ status: Task.STATUS.DONE });

        const history = await agent.get(
            `/api/task/${task.uid}/recurring-history`
        );

        expect(history.body.total).toBe(2);
        expect(history.body.completed_count).toBe(1);
        expect(history.body.skipped_count).toBe(1);
        expect(history.body.made_up_count).toBe(1);

        // Stats entry: the completion (not the skip) feeds the metrics.
        const metrics = await agent.get('/api/tasks/metrics');
        const completedTodayIds = metrics.body.tasks_completed_today.map(
            (t) => t.id
        );
        expect(completedTodayIds).toContain(task.id);
    });
});
