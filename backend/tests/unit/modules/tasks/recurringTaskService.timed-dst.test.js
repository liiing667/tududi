const moment = require('moment-timezone');
const {
    calculateNextDueDate,
    calculateVirtualOccurrences,
} = require('../../../../modules/tasks/recurringTaskService');

// A timed recurring task is anchored to a wall-clock time in the user's
// timezone. Advancing occurrences with UTC arithmetic moves that clock by an
// hour across each DST change; the rule must instead keep the local clock
// fixed, and the preview must use the exact same stepping as a real
// completion (planOccurrenceAdvance) or skip.
describe('RecurringTaskService - timed occurrences keep the local clock across DST', () => {
    const timezone = 'America/New_York';

    // 2024 DST changes in New York:
    //   spring forward  Mar 10, 02:00 EST -> 03:00 EDT (UTC-5 -> UTC-4)
    //   fall back       Nov  3, 02:00 EDT -> 01:00 EST (UTC-4 -> UTC-5)
    describe('daily timed task', () => {
        const task = {
            recurrence_type: 'daily',
            recurrence_interval: 1,
            due_has_time: true,
        };

        const localClock = (instant) =>
            moment.tz(instant, timezone).format('YYYY-MM-DD HH:mm');

        it('keeps 09:00 local through the spring-forward change', () => {
            const before = moment
                .tz('2024-03-08 09:00', timezone)
                .toDate();

            let cursor = before;
            const clocks = [];
            for (let i = 0; i < 5; i += 1) {
                clocks.push(localClock(cursor));
                cursor = calculateNextDueDate(task, cursor, timezone);
            }

            expect(clocks).toEqual([
                '2024-03-08 09:00',
                '2024-03-09 09:00',
                '2024-03-10 09:00', // DST day, still 09:00 local
                '2024-03-11 09:00',
                '2024-03-12 09:00',
            ]);

            // The UTC instant shifts by one hour, proving the local clock
            // (not the UTC offset) is what stays fixed.
            expect(
                moment
                    .tz('2024-03-09 09:00', timezone)
                    .toDate()
                    .getTime() -
                    moment
                        .tz('2024-03-10 09:00', timezone)
                        .toDate()
                        .getTime()
            ).toBe(23 * 60 * 60 * 1000);
        });

        it('keeps 09:00 local through the fall-back change', () => {
            const before = moment
                .tz('2024-11-01 09:00', timezone)
                .toDate();

            let cursor = before;
            const clocks = [];
            for (let i = 0; i < 5; i += 1) {
                clocks.push(localClock(cursor));
                cursor = calculateNextDueDate(task, cursor, timezone);
            }

            expect(clocks).toEqual([
                '2024-11-01 09:00',
                '2024-11-02 09:00',
                '2024-11-03 09:00', // DST day, still 09:00 local
                '2024-11-04 09:00',
                '2024-11-05 09:00',
            ]);

            expect(
                moment
                    .tz('2024-11-03 09:00', timezone)
                    .toDate()
                    .getTime() -
                    moment
                        .tz('2024-11-02 09:00', timezone)
                        .toDate()
                        .getTime()
            ).toBe(25 * 60 * 60 * 1000);
        });

        it('survives both clock changes in one series', () => {
            let cursor = moment
                .tz('2024-03-08 09:00', timezone)
                .toDate();

            for (let i = 0; i < 250; i += 1) {
                expect(moment.tz(cursor, timezone).format('HH:mm')).toBe(
                    '09:00'
                );
                cursor = calculateNextDueDate(task, cursor, timezone);
            }

            expect(moment.tz(cursor, timezone).format('YYYY-MM-DD HH:mm')).toBe(
                '2024-11-13 09:00'
            );
        });
    });

    describe('weekly timed task', () => {
        it('keeps the weekday and local clock across the spring change', () => {
            const task = {
                recurrence_type: 'weekly',
                recurrence_interval: 1,
                recurrence_weekday: 1, // Monday
                due_has_time: true,
            };
            // Monday 2024-03-04 08:30 New York time
            const cursor = calculateNextDueDate(
                task,
                moment.tz('2024-03-04 08:30', timezone).toDate(),
                timezone
            );

            expect(
                moment
                    .tz(cursor, timezone)
                    .format('YYYY-MM-DD dddd HH:mm')
            ).toBe('2024-03-11 Monday 08:30');
        });

        it('keeps every weekday of a multi-weekday pattern at the same clock', () => {
            const task = {
                recurrence_type: 'weekly',
                recurrence_interval: 1,
                recurrence_weekdays: [1, 3, 5], // Mon/Wed/Fri
                due_has_time: true,
            };

            let cursor = moment
                .tz('2024-03-08 07:15', timezone) // Friday before spring forward
                .toDate();
            const clocks = [];
            for (let i = 0; i < 6; i += 1) {
                clocks.push(
                    moment.tz(cursor, timezone).format('dddd HH:mm')
                );
                cursor = calculateNextDueDate(task, cursor, timezone);
            }

            expect(clocks).toEqual([
                'Friday 07:15',
                'Monday 07:15', // 2024-03-11, after the change
                'Wednesday 07:15',
                'Friday 07:15',
                'Monday 07:15',
                'Wednesday 07:15',
            ]);
        });
    });

    describe('preview and real advancement share one rule', () => {
        it('produces identical instants from virtual occurrences and stepping', () => {
            const task = {
                recurrence_type: 'daily',
                recurrence_interval: 1,
                due_has_time: true,
                due_date: moment
                    .tz('2024-03-07 21:45', timezone)
                    .toDate(),
            };

            const preview = calculateVirtualOccurrences(
                task,
                10,
                null,
                timezone
            );

            let cursor = new Date(task.due_date);
            const stepped = [];
            for (let i = 0; i < 10; i += 1) {
                stepped.push(new Date(cursor));
                cursor = calculateNextDueDate(task, cursor, timezone);
            }

            expect(preview.map((o) => o.due_date.getTime())).toEqual(
                stepped.map((d) => d.getTime())
            );
            preview.forEach((occurrence) => {
                expect(
                    moment
                        .tz(occurrence.due_date, timezone)
                        .format('HH:mm')
                ).toBe('21:45');
            });
        });
    });

    describe('date-only tasks are untouched', () => {
        it('still advances a date-only daily task with UTC end-of-day storage', () => {
            const task = {
                recurrence_type: 'daily',
                recurrence_interval: 1,
                due_has_time: false,
            };
            const start = new Date(Date.UTC(2024, 2, 9, 23, 59, 59, 999));

            const next = calculateNextDueDate(task, start, timezone);

            expect(next.toISOString()).toBe('2024-03-10T23:59:59.999Z');
        });
    });
});
