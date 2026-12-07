const { Task, RecurringCompletion, sequelize } = require('../../../models');
const moment = require('moment-timezone');
const taskRepository = require('../repository');
const {
    calculateNextDueDate,
    shouldGenerateNextTask,
} = require('../recurringTaskService');
const { logEvent } = require('../taskEventService');
const { logError } = require('../../../services/logService');
const {
    processDueDateForResponse,
    getSafeTimezone,
    dateStringToUTC,
    getCurrentDateInTimezone,
    getWeekdayInTimezone,
    utcToUserDateString,
} = require('../../../utils/timezone-utils');

async function handleRecurrenceUpdate(task, recurrenceFields, reqBody) {
    // Check if recurrence fields changed
    const recurrenceChanged = recurrenceFields.some((field) => {
        const newValue = reqBody[field];
        return newValue !== undefined && newValue !== task[field];
    });

    // Also check if template fields that affect instances have changed
    // These fields should be propagated to all future instances
    const templateFieldsChanged = [
        'name',
        'project_id',
        'priority',
        'note',
        'assigned_to',
        'involves',
    ].some((field) => {
        const newValue = reqBody[field];
        return newValue !== undefined && newValue !== task[field];
    });

    const shouldRegenerateInstances =
        (recurrenceChanged || templateFieldsChanged) &&
        task.recurrence_type !== 'none';

    if (!shouldRegenerateInstances) {
        return false;
    }

    const childTasks = await taskRepository.findRecurringChildren(task.id);

    if (childTasks.length > 0) {
        const now = new Date();
        const futureInstances = childTasks.filter((child) => {
            if (!child.due_date) return true;
            return new Date(child.due_date) > now;
        });

        const newRecurrenceType =
            reqBody.recurrence_type !== undefined
                ? reqBody.recurrence_type
                : task.recurrence_type;

        if (newRecurrenceType !== 'none') {
            for (const futureInstance of futureInstances) {
                try {
                    await futureInstance.destroy();
                } catch (error) {
                    // If dependent records block deletion (e.g., subtasks FK), skip that instance
                    console.warn(
                        'Skipping recurring instance deletion due to constraint:',
                        {
                            id: futureInstance.id,
                            error: error?.message,
                        }
                    );
                }
            }
        }
    }

    return shouldRegenerateInstances;
}

async function calculateNextIterations(task, startFromDate, userTimezone) {
    const iterations = [];
    const safeTimezone = getSafeTimezone(userTimezone);

    // Get today's date string in user's local timezone (YYYY-MM-DD)
    let todayLocalStr;
    if (startFromDate) {
        if (typeof startFromDate === 'string') {
            todayLocalStr = moment
                .tz(startFromDate, safeTimezone)
                .format('YYYY-MM-DD');
        } else {
            // Handle Date objects passed from tests
            todayLocalStr = moment
                .utc(startFromDate)
                .tz(safeTimezone)
                .format('YYYY-MM-DD');
        }
    } else {
        todayLocalStr = getCurrentDateInTimezone(safeTimezone);
    }

    // Parse start date using start-of-day in user timezone (used for weekly/daily logic)
    let startDate = dateStringToUTC(todayLocalStr, safeTimezone, 'start');

    // Daily and weekly recurrence repeat on a fixed cadence measured from the
    // task's own due date (e.g. "every 14 days"), so the due date - not
    // "today" - determines which dates are valid occurrences. Anchor on it
    // and fast-forward through real occurrences (via calculateNextDueDate,
    // the same stepping logic used to generate the next real instance) until
    // we reach today. Recalculating the pattern from "today" instead loses
    // that phase and produces the wrong days whenever the interval is
    // greater than 1 (#1489).
    if (
        (task.recurrence_type === 'daily' ||
            task.recurrence_type === 'weekly') &&
        task.due_date
    ) {
        let cursor = new Date(task.due_date);
        if (!isNaN(cursor.getTime())) {
            while (cursor < startDate) {
                const next = calculateNextDueDate(task, cursor, safeTimezone);
                if (!next) break;
                cursor = next;
            }

            for (let i = 0; i < 6 && cursor; i++) {
                if (task.recurrence_end_date) {
                    const endDate = new Date(task.recurrence_end_date);
                    if (cursor > endDate) break;
                }

                iterations.push({
                    date: processDueDateForResponse(cursor, safeTimezone),
                    utc_date: cursor.toISOString(),
                });

                cursor = calculateNextDueDate(task, cursor, safeTimezone);
            }

            return iterations;
        }
    }

    let nextDate = new Date(startDate);
    let includesToday = false;

    // Check if today matches the recurrence pattern
    if (task.recurrence_type === 'weekly') {
        // Check if today matches any of the weekdays
        if (task.recurrence_weekdays) {
            // Note: Sequelize getter already parses JSON, so it's already an array
            const weekdays = Array.isArray(task.recurrence_weekdays)
                ? task.recurrence_weekdays
                : JSON.parse(task.recurrence_weekdays);
            const todayWeekday = getWeekdayInTimezone(nextDate, safeTimezone);
            includesToday = weekdays.includes(todayWeekday);
        } else if (
            task.recurrence_weekday !== null &&
            task.recurrence_weekday !== undefined
        ) {
            const todayWeekday = getWeekdayInTimezone(nextDate, safeTimezone);
            includesToday = task.recurrence_weekday === todayWeekday;
        }
    } else if (task.recurrence_type === 'daily') {
        includesToday = true;
    } else if (task.recurrence_type === 'monthly') {
        // Use the LOCAL date components to avoid UTC offset drift.
        // For UTC+ users, start-of-day UTC is the previous UTC day, so
        // startDate.getUTCDate() would return the wrong day number.
        const localParts = todayLocalStr.split('-');
        const localYear = parseInt(localParts[0], 10);
        const localMonth = parseInt(localParts[1], 10) - 1; // 0-indexed
        const localDay = parseInt(localParts[2], 10);

        const targetDay =
            task.recurrence_month_day !== null &&
            task.recurrence_month_day !== undefined
                ? task.recurrence_month_day
                : localDay;

        if (targetDay > localDay) {
            const maxDayInMonth = new Date(
                Date.UTC(localYear, localMonth + 1, 0)
            ).getUTCDate();

            if (targetDay <= maxDayInMonth) {
                includesToday = true;
                // Build the target date from local components and convert to UTC.
                // This avoids the UTC-hour carry that causes a +1 day shift for UTC+ zones.
                const targetLocalDateStr = `${localParts[0]}-${localParts[1]}-${String(targetDay).padStart(2, '0')}`;
                nextDate = dateStringToUTC(
                    targetLocalDateStr,
                    safeTimezone,
                    'start'
                );
            }
        }
    }

    // If today doesn't match, calculate the next occurrence
    if (!includesToday) {
        // Same stepping rule as a real completion: local calendar fields for
        // monthly patterns and the fixed local wall-clock time for timed
        // daily/weekly series, so a preview can never disagree with what
        // actually happens when the occurrence is completed or skipped.
        nextDate = calculateNextDueDate(task, startDate, safeTimezone);
    }

    for (let i = 0; i < 6 && nextDate; i++) {
        if (task.recurrence_end_date) {
            const endDate = new Date(task.recurrence_end_date);
            if (nextDate > endDate) {
                break;
            }
        }

        iterations.push({
            date: processDueDateForResponse(
                nextDate,
                getSafeTimezone(userTimezone)
            ),
            utc_date: nextDate.toISOString(),
        });

        nextDate = calculateNextDueDate(task, nextDate, safeTimezone);
    }

    return iterations;
}

const OCCURRENCE_RECURRENCE_FIELDS = [
    'recurrence_interval',
    'recurrence_end_date',
    'recurrence_weekday',
    'recurrence_weekdays',
    'recurrence_month_day',
    'recurrence_week_of_month',
];

// overrides are pending attribute changes (a PATCH body) that win over the
// stored values. Returns null for non-recurring tasks and generated instances.
function planOccurrenceAdvance(
    task,
    { overrides = {}, timezone = 'UTC', now = new Date() } = {}
) {
    const resolve = (field) =>
        overrides[field] !== undefined ? overrides[field] : task[field];

    const recurrenceType = resolve('recurrence_type');
    if (
        !recurrenceType ||
        recurrenceType === 'none' ||
        task.recurring_parent_id
    ) {
        return null;
    }

    const completionBased = resolve('completion_based');
    const dueDate = resolve('due_date');
    const hasOriginalDueDate =
        dueDate !== undefined && dueDate !== null && dueDate !== '';
    const originalDueDate = hasOriginalDueDate
        ? new Date(dueDate)
        : new Date(now);

    const recurrenceContext = {
        ...(typeof task.get === 'function' ? task.get({ plain: true }) : task),
        recurrence_type: recurrenceType,
        completion_based: completionBased,
        due_date: originalDueDate,
    };
    for (const field of OCCURRENCE_RECURRENCE_FIELDS) {
        recurrenceContext[field] = resolve(field);
    }

    const baseDate = completionBased ? now : new Date(originalDueDate);
    const nextDueDate = calculateNextDueDate(
        recurrenceContext,
        baseDate,
        getSafeTimezone(timezone)
    );

    return {
        completedAt: now,
        originalDueDate: new Date(originalDueDate),
        nextDueDate,
        hasNext: Boolean(
            nextDueDate &&
            shouldGenerateNextTask(recurrenceContext, nextDueDate)
        ),
        completionBased,
    };
}

async function recordOccurrence(task, occurrence, userId) {
    await RecurringCompletion.create({
        task_id: task.id,
        completed_at: occurrence.completedAt,
        original_due_date: occurrence.originalDueDate,
        skipped: false,
    });

    await recordOccurrenceAuditEvent(task, occurrence, userId);
}

// Best-effort audit trail for a completion whose history row was written
// inside the advancement transaction (see persistOccurrenceAdvance).
async function recordOccurrenceAuditEvent(task, occurrence, userId) {
    try {
        await logEvent({
            taskId: task.id,
            userId,
            eventType: 'recurring_occurrence_completed',
            fieldName: 'recurrence',
            oldValue: occurrence.originalDueDate,
            newValue: occurrence.nextDueDate,
            metadata: {
                action: 'recurring_occurrence_completed',
                original_due_date: occurrence.originalDueDate.toISOString(),
                next_due_date: occurrence.nextDueDate?.toISOString?.() ?? null,
                completion_based: occurrence.completionBased,
            },
        });
    } catch (eventError) {
        logError(
            'Error logging recurring occurrence completion event:',
            eventError
        );
    }
}

// How many times a transient write (deadlock, connection reset, ...) is
// retried before the caller sees the failure.
const OCCURRENCE_WRITE_MAX_ATTEMPTS = 3;
const OCCURRENCE_WRITE_RETRY_DELAY_MS = 100;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Runs a recurring occurrence write, retrying transient database failures.
// Retries are safe because every attempt runs inside a transaction: either
// both the task advancement and the history row commit together, or neither
// does, so the task can never move on without its completion record.
async function withOccurrenceWriteRetry(operation) {
    let lastError;

    for (let attempt = 1; attempt <= OCCURRENCE_WRITE_MAX_ATTEMPTS; attempt += 1) {
        try {
            return await sequelize.transaction((transaction) =>
                operation(transaction)
            );
        } catch (error) {
            lastError = error;
            const connectionCode =
                error?.parent?.code || error?.original?.code || error?.code;
            // Only transient Sequelize failures are worth retrying; a
            // validation or constraint error would fail identically again.
            const isTransientSequelizeError = [
                'SequelizeConnectionError',
                'SequelizeConnectionRefusedError',
                'SequelizeConnectionTimedOutError',
                'SequelizeTimeoutError',
                'SequelizeHostNotReachableError',
                'SequelizeHostNotFoundError',
                'SequelizeConnectionAcquireTimeoutError',
            ].includes(error?.name);
            const retryable =
                isTransientSequelizeError ||
                [
                    'ECONNRESET',
                    'ETIMEDOUT',
                    'EPIPE',
                    'PROTOCOL_CONNECTION_LOST',
                    // PostgreSQL transient SQL states surface as a generic
                    // SequelizeDatabaseError, so retry on their SQL codes.
                    '40P01', // deadlock_detected
                    '55P03', // lock_not_available
                    '57P03', // cannot_connect_now
                    '08006', // connection_failure
                ].includes(connectionCode);

            if (!retryable || attempt === OCCURRENCE_WRITE_MAX_ATTEMPTS) {
                throw error;
            }

            logError(
                `Transient failure writing recurring occurrence ` +
                    `(attempt ${attempt}/${OCCURRENCE_WRITE_MAX_ATTEMPTS}), ` +
                    'retrying:',
                error
            );
            await sleep(OCCURRENCE_WRITE_RETRY_DELAY_MS * attempt);
        }
    }

    throw lastError;
}

// True when the history already holds the row for this occurrence, so a
// retried request after a lost response cannot double-count a completion.
async function findRecordedOccurrence(taskId, originalDueDate, skipped) {
    if (!originalDueDate) return null;
    return RecurringCompletion.findOne({
        where: {
            task_id: taskId,
            original_due_date: originalDueDate,
            skipped,
        },
    });
}

// Writes the task update and its recurring history row together, with the
// same retry/transaction guarantees as completeOccurrence. Used by the main
// PATCH route, which carries other attribute changes alongside completion.
async function persistOccurrenceAdvance(
    task,
    taskAttributes,
    occurrence
) {
    await withOccurrenceWriteRetry(async (transaction) => {
        await task.update(taskAttributes, { transaction });

        await RecurringCompletion.create(
            {
                task_id: task.id,
                completed_at: occurrence.completedAt,
                original_due_date: occurrence.originalDueDate,
                skipped: false,
            },
            { transaction }
        );
    });
}

// Moves the task to its next due date and back to not started, or leaves it
// done when the series has ended. Returns null for non-recurring tasks.
async function completeOccurrence(task, { timezone = 'UTC', userId } = {}) {
    const occurrence = planOccurrenceAdvance(task, { timezone });
    if (!occurrence) return null;

    // Idempotent recovery: if a previous attempt already committed the
    // history row (e.g. the response was lost), don't advance the task again.
    const alreadyRecorded = await findRecordedOccurrence(
        task.id,
        occurrence.originalDueDate,
        false
    );
    if (alreadyRecorded) {
        return occurrence;
    }

    await withOccurrenceWriteRetry(async (transaction) => {
        await task.update(
            occurrence.hasNext
                ? {
                      status: Task.STATUS.NOT_STARTED,
                      completed_at: null,
                      due_date: occurrence.nextDueDate,
                  }
                : {
                      status: Task.STATUS.DONE,
                      completed_at: occurrence.completedAt,
                  },
            { transaction }
        );

        await RecurringCompletion.create(
            {
                task_id: task.id,
                completed_at: occurrence.completedAt,
                original_due_date: occurrence.originalDueDate,
                skipped: false,
            },
            { transaction }
        );
    });

    // The audit event is best-effort and never blocks or rolls back the
    // completion; mirror recordOccurrence's existing behaviour.
    try {
        await logEvent({
            taskId: task.id,
            userId,
            eventType: 'recurring_occurrence_completed',
            fieldName: 'recurrence',
            oldValue: occurrence.originalDueDate,
            newValue: occurrence.nextDueDate,
            metadata: {
                action: 'recurring_occurrence_completed',
                original_due_date: occurrence.originalDueDate.toISOString(),
                next_due_date:
                    occurrence.nextDueDate?.toISOString?.() ?? null,
                completion_based: occurrence.completionBased,
            },
        });
    } catch (eventError) {
        logError(
            'Error logging recurring occurrence completion event:',
            eventError
        );
    }

    return occurrence;
}

// Moves a recurring task to its next due date without completing it. The
// occurrence is recorded with skipped = true, so stats, streaks and the daily
// plan, which all read only skipped = false rows, ignore it.
async function skipRecurringOccurrence(task, userId, userTimezone) {
    if (
        !task.recurrence_type ||
        task.recurrence_type === 'none' ||
        task.recurring_parent_id
    ) {
        return { error: 'Only recurring tasks can skip an occurrence.' };
    }

    if (task.status === Task.STATUS.DONE || task.status === 'done') {
        return { error: 'Completed tasks cannot skip an occurrence.' };
    }

    const skippedAt = new Date();
    const originalDueDate = task.due_date
        ? new Date(task.due_date)
        : new Date(skippedAt);
    const recurrenceContext = {
        ...task.get({ plain: true }),
        due_date: originalDueDate,
    };
    const baseDate = task.completion_based
        ? skippedAt
        : new Date(originalDueDate);
    const nextDueDate = calculateNextDueDate(
        recurrenceContext,
        baseDate,
        getSafeTimezone(userTimezone)
    );

    if (
        !nextDueDate ||
        !shouldGenerateNextTask(recurrenceContext, nextDueDate)
    ) {
        return { error: 'This task has no next occurrence to skip to.' };
    }

    // Atomic with the completion path: the due date moves only if the
    // skipped history row is written in the same transaction, with the same
    // retry safety for transient database failures.
    await withOccurrenceWriteRetry(async (transaction) => {
        await task.update(
            {
                due_date: nextDueDate,
                status: Task.STATUS.NOT_STARTED,
                completed_at: null,
            },
            { transaction }
        );

        await RecurringCompletion.create(
            {
                task_id: task.id,
                completed_at: skippedAt,
                original_due_date: originalDueDate,
                skipped: true,
            },
            { transaction }
        );
    });

    try {
        await logEvent({
            taskId: task.id,
            userId,
            eventType: 'recurring_occurrence_skipped',
            fieldName: 'recurrence',
            oldValue: originalDueDate,
            newValue: nextDueDate,
            metadata: {
                action: 'recurring_occurrence_skipped',
                original_due_date: originalDueDate.toISOString(),
                next_due_date: nextDueDate.toISOString(),
            },
        });
    } catch (eventError) {
        logError('Error logging recurring occurrence skip event:', eventError);
    }

    return { originalDueDate, nextDueDate };
}

async function getRecurringHistory(task, timezone, { limit, offset }) {
    const safeTimezone = getSafeTimezone(timezone);
    const where = { task_id: task.id };
    const [rows, total, skippedCount] = await Promise.all([
        RecurringCompletion.findAll({
            where,
            order: [
                ['completed_at', 'DESC'],
                ['id', 'DESC'],
            ],
            limit,
            offset,
        }),
        RecurringCompletion.count({ where }),
        RecurringCompletion.count({ where: { ...where, skipped: true } }),
    ]);

    // A make-up is a real completion landed on a later local calendar day
    // than the one it was scheduled for. Skipped rows never count because
    // they were not done at all. The count spans the whole series, not just
    // the current page, so it is computed in SQL on local date parts.
    const madeUpCountRow = await sequelize.query(
        `SELECT COUNT(*)::int AS count
         FROM recurring_completions
         WHERE task_id = :taskId
           AND skipped = false
           AND (completed_at AT TIME ZONE :timezone)::date
             > (original_due_date AT TIME ZONE :timezone)::date`,
        {
            replacements: { taskId: task.id, timezone: safeTimezone },
            type: sequelize.QueryTypes.SELECT,
        }
    );
    const madeUpCount = madeUpCountRow[0]?.count || 0;

    const occurrences = rows.map((row) => {
        const scheduledFor = utcToUserDateString(
            row.original_due_date,
            safeTimezone
        );
        const completedDate = utcToUserDateString(
            row.completed_at,
            safeTimezone
        );
        const madeUp =
            !row.skipped &&
            Boolean(scheduledFor) &&
            Boolean(completedDate) &&
            completedDate > scheduledFor;

        return {
            id: row.id,
            scheduled_for: scheduledFor,
            completed_at: row.completed_at.toISOString(),
            completed_date: completedDate,
            skipped: Boolean(row.skipped),
            made_up: madeUp,
        };
    });

    return {
        occurrences,
        total,
        completed_count: total - skippedCount,
        skipped_count: skippedCount,
        made_up_count: madeUpCount,
        has_more: offset + rows.length < total,
    };
}

module.exports = {
    getRecurringHistory,
    handleRecurrenceUpdate,
    calculateNextIterations,
    planOccurrenceAdvance,
    recordOccurrence,
    recordOccurrenceAuditEvent,
    withOccurrenceWriteRetry,
    findRecordedOccurrence,
    persistOccurrenceAdvance,
    completeOccurrence,
    skipRecurringOccurrence,
};
