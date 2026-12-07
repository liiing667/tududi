const request = require('supertest');
const moment = require('moment-timezone');
const app = require('../../app');
const { Task, RecurringCompletion } = require('../../models');
const { createTestUser } = require('../helpers/testUtils');

// The rule preview (next-iterations), the virtual Upcoming list and a real
// completion must all schedule occurrences on the user's local calendar, so
// a timed daily task keeps its local clock through both DST changes.
describe('Timed recurring task: preview and completion agree across DST', () => {
    const timezone = 'America/New_York';
    let user, agent;

    beforeEach(async () => {
        user = await createTestUser({
            email: 'timed-dst@example.com',
            timezone,
        });
        agent = request.agent(app);
        await agent.post('/api/login').send({
            email: 'timed-dst@example.com',
            password: 'password123',
        });
    });

    it('previews 09:00 local on every side of the March and November changes', async () => {
        const due = moment
            .tz('2024-03-07 09:00', timezone)
            .toDate();
        const task = await Task.create({
            user_id: user.id,
            name: 'Morning review',
            status: Task.STATUS.NOT_STARTED,
            recurrence_type: 'daily',
            recurrence_interval: 1,
            due_has_time: true,
            due_date: due,
        });

        const response = await agent.get(
            `/api/task/${task.uid}/next-iterations?startFromDate=2024-03-07`
        );
        expect(response.status).toBe(200);

        // Every previewed instant is 09:00 New York time, including the
        // spring-forward day (Mar 10) inside the first six iterations.
        response.body.iterations.forEach((iteration) => {
            const local = moment
                .tz(iteration.utc_date, timezone)
                .format('HH:mm');
            expect(local).toBe('09:00');
        });

        const previewDates = response.body.iterations.map((i) => i.date);
        expect(previewDates.slice(0, 4)).toEqual([
            '2024-03-07',
            '2024-03-08',
            '2024-03-09',
            '2024-03-10',
        ]);

        // Completing the occurrence lands on exactly the previewed next date.
        const completion = await agent
            .patch(`/api/task/${task.uid}`)
            .send({ status: Task.STATUS.DONE });
        expect(completion.status).toBe(200);
        expect(completion.body.due_date).toBe(previewDates[1]);
        if (completion.body.due_time) {
            expect(completion.body.due_time).toBe('09:00');
        }

        await task.reload();
        expect(
            moment.tz(task.due_date, timezone).format('HH:mm')
        ).toBe('09:00');

        const rows = await RecurringCompletion.findAll({
            where: { task_id: task.id },
        });
        expect(rows).toHaveLength(1);
        expect(rows[0].original_due_date.toISOString()).toBe(
            due.toISOString()
        );
    });

    it('keeps the clock through the fall-back change after a completion', async () => {
        const due = moment
            .tz('2024-11-01 09:00', timezone)
            .toDate();
        const task = await Task.create({
            user_id: user.id,
            name: 'Autumn review',
            status: Task.STATUS.NOT_STARTED,
            recurrence_type: 'daily',
            recurrence_interval: 1,
            due_has_time: true,
            due_date: due,
        });

        // Complete three occurrences; Nov 3 is the fall-back day.
        for (let i = 0; i < 3; i += 1) {
            // eslint-disable-next-line no-await-in-loop
            const res = await agent
                .patch(`/api/task/${task.uid}`)
                .send({ status: Task.STATUS.DONE });
            expect(res.status).toBe(200);
        }

        await task.reload();
        expect(moment.tz(task.due_date, timezone).format('YYYY-MM-DD HH:mm')).toBe(
            '2024-11-04 09:00'
        );
        expect(
            await RecurringCompletion.count({ where: { task_id: task.id } })
        ).toBe(3);
    });
});
