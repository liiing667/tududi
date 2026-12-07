'use strict';

const moment = require('moment-timezone');
const { Op } = require('sequelize');
const { Task } = require('../../models');
const {
    getSafeTimezone,
    getDayBoundsInUTC,
} = require('../../utils/timezone-utils');
const { taskPayload } = require('./taskEvents');

const MAX_PER_SECTION = 50;
const OPEN_STATUSES_EXCLUDED = [
    Task.STATUS.DONE,
    Task.STATUS.ARCHIVED,
    Task.STATUS.CANCELLED,
];

async function findTasks(userId, where) {
    return Task.findAll({
        where: {
            user_id: userId,
            habit_mode: { [Op.not]: true },
            status: { [Op.notIn]: OPEN_STATUSES_EXCLUDED },
            ...where,
        },
        order: [
            ['due_date', 'ASC'],
            ['priority', 'DESC'],
            ['id', 'ASC'],
        ],
        limit: MAX_PER_SECTION,
    });
}

// Today's open work for one user, in their timezone: what is overdue, what
// is due today and what is in progress.
async function buildSummary(user, now = new Date(), options = {}) {
    const timezone = getSafeTimezone(user.timezone);
    const date = options.date || moment.tz(now, timezone).format('YYYY-MM-DD');
    const { start, end } = getDayBoundsInUTC(date, timezone);

    const [overdue, dueToday, inProgress] = await Promise.all([
        findTasks(user.id, { due_date: { [Op.lt]: start } }),
        findTasks(user.id, { due_date: { [Op.gte]: start, [Op.lte]: end } }),
        findTasks(user.id, { status: Task.STATUS.IN_PROGRESS }),
    ]);

    const serialize = (tasks) => Promise.all(tasks.map(taskPayload));
    const data = {
        date,
        timezone,
        overdue: await serialize(overdue),
        due_today: await serialize(dueToday),
        in_progress: await serialize(inProgress),
    };

    const lines = [
        `Today: ${dueToday.length} due, ${overdue.length} overdue, ${inProgress.length} in progress`,
    ];
    const section = (title, tasks) => {
        if (tasks.length === 0) return;
        lines.push('', title, ...tasks.map((task) => `- ${task.name}`));
    };
    section('Overdue', overdue);
    section('Due today', dueToday);
    section('In progress', inProgress);

    return { text: lines.join('\n'), data };
}

// Runs every few minutes from the task scheduler. The daily-report ledger
// separates assembly from per-endpoint delivery and advances the schedule
// cursor only after a report and delivery rows are durably queued.
async function sendDueSummaries({ now = new Date() } = {}) {
    const {
        processScheduledSummaries,
    } = require('../daily-reports/dailyReportService');
    return processScheduledSummaries({ now });
}

module.exports = { buildSummary, sendDueSummaries };
