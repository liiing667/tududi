'use strict';

const moment = require('moment-timezone');
const { Op } = require('sequelize');
const { DailyReport, User, Webhook, WebhookDelivery } = require('../../models');
const { getSafeTimezone } = require('../../utils/timezone-utils');
const secretCipher = require('../../shared/crypto/secretCipher');
const { uid } = require('../../utils/uid');
const { logError } = require('../../services/logService');
const { NotFoundError, ValidationError } = require('../../shared/errors');
const dispatcher = require('../webhooks/dispatcher');

const REPORT_KIND = 'daily_summary';
const DEFAULT_DAYS = 14;
const MAX_DAYS = 60;
const MAX_ERROR_LENGTH = 500;

function clipError(error) {
    const text =
        error?.message ||
        error?.code ||
        (typeof error === 'string' ? error : 'Assembly failed');
    return String(text).slice(0, MAX_ERROR_LENGTH);
}

function isValidLocalDate(value) {
    return (
        typeof value === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(value) &&
        moment(value, 'YYYY-MM-DD', true).isValid()
    );
}

function localDateFor(user, now = new Date()) {
    return moment.tz(now, getSafeTimezone(user?.timezone)).format('YYYY-MM-DD');
}

function hostOf(webhook) {
    try {
        return new URL(secretCipher.decrypt(webhook.url)).host;
    } catch {
        return null;
    }
}

function isDailyWebhook(webhook) {
    return (
        !!webhook &&
        Array.isArray(webhook.events) &&
        webhook.events.includes(REPORT_KIND)
    );
}

function deliveryState(delivery) {
    if (!delivery) return 'missing';
    if (delivery.status === 'delivered') return 'confirmed';
    if (delivery.status === 'failed') return 'failed';
    if (delivery.status === 'sending') return 'sending';
    return 'pending';
}

function serializeRecipient(webhook, delivery, report) {
    const endpoint = webhook || delivery?.Webhook || null;
    const state = deliveryState(delivery);
    return {
        webhook_uid: endpoint?.uid || null,
        webhook_name: endpoint?.name || 'Deleted endpoint',
        host: hostOf(endpoint),
        enabled: endpoint?.enabled ?? false,
        disabled_reason: endpoint?.disabled_reason || null,
        disabled_at: endpoint?.disabled_at || null,
        disabled_failure_count: endpoint?.disabled_failure_count ?? null,
        failure_count: endpoint?.failure_count ?? 0,
        last_delivery_at: endpoint?.last_delivery_at || null,
        last_delivery_status: endpoint?.last_delivery_status || null,
        delivery_uid: delivery?.uid || null,
        event_key: delivery?.event_key || report?.uid || null,
        status: delivery?.status || 'missing',
        state,
        attempts: delivery?.attempts || 0,
        accepted_attempts: delivery?.accepted_attempts || 0,
        response_status: delivery?.response_status ?? null,
        error: delivery?.error || null,
        created_at: delivery?.created_at || null,
        delivered_at: delivery?.delivered_at || null,
        confirmed_at: delivery?.confirmed_at || delivery?.delivered_at || null,
        next_attempt_at: delivery?.next_attempt_at || null,
    };
}

function summarizeReport(report, { webhooks = [], deliveries = [] } = {}) {
    const deliveryByWebhook = new Map(
        deliveries.map((delivery) => [delivery.webhook_id, delivery])
    );
    const webhookById = new Map(
        webhooks.map((webhook) => [webhook.id, webhook])
    );

    for (const delivery of deliveries) {
        if (delivery.Webhook && !webhookById.has(delivery.webhook_id)) {
            webhookById.set(delivery.webhook_id, delivery.Webhook);
        }
    }

    const endpointIds = new Set([
        ...webhooks.map((webhook) => webhook.id),
        ...deliveries.map((delivery) => delivery.webhook_id),
    ]);

    const recipients = [...endpointIds]
        .map((webhookId) =>
            serializeRecipient(
                webhookById.get(webhookId) || null,
                deliveryByWebhook.get(webhookId) || null,
                report
            )
        )
        .sort((a, b) =>
            (a.webhook_name || '').localeCompare(b.webhook_name || '')
        );

    const confirmedCount = recipients.filter(
        (recipient) => recipient.state === 'confirmed'
    ).length;
    const failedCount = recipients.filter(
        (recipient) => recipient.state === 'failed'
    ).length;
    const pendingCount = recipients.filter((recipient) =>
        ['missing', 'pending', 'sending'].includes(recipient.state)
    ).length;

    let deliveryState = 'not_generated';
    if (report?.assembly_status === 'ready') {
        if (recipients.length === 0) {
            deliveryState = 'no_recipients';
        } else if (confirmedCount === recipients.length) {
            deliveryState = 'confirmed';
        } else if (failedCount > 0 && confirmedCount > 0) {
            deliveryState = 'partial_failed';
        } else if (failedCount > 0) {
            deliveryState = 'failed';
        } else {
            deliveryState = 'pending';
        }
    }

    let overallState = 'not_generated';
    if (report?.assembly_status === 'failed') {
        overallState = 'generation_failed';
    } else if (report?.assembly_status === 'ready') {
        overallState =
            deliveryState === 'confirmed' ? 'confirmed' : 'pending_delivery';
    }

    return {
        uid: report?.uid || null,
        event_uid: report?.uid || null,
        report_date: report?.report_date || null,
        timezone: report?.timezone || 'UTC',
        kind: report?.kind || REPORT_KIND,
        assembly_status: report?.assembly_status || 'missing',
        assembly_attempts: report?.assembly_attempts || 0,
        assembly_error: report?.assembly_error || null,
        title: report?.title || null,
        summary_excerpt: report?.summary_text
            ? String(report.summary_text).slice(0, 500)
            : null,
        generated_at: report?.assembled_at || null,
        created_at: report?.created_at || null,
        updated_at: report?.updated_at || null,
        state: overallState,
        delivery_state: deliveryState,
        recipient_count: recipients.length,
        confirmed_count: confirmedCount,
        pending_count: pendingCount,
        failed_count: failedCount,
        recipients,
    };
}

async function findOrCreateReport(userId, date, timezone) {
    const [report, created] = await DailyReport.findOrCreate({
        where: {
            user_id: userId,
            report_date: date,
            kind: REPORT_KIND,
        },
        defaults: {
            uid: uid(),
            timezone: getSafeTimezone(timezone),
            assembly_status: 'pending',
        },
    });

    if (!created && timezone && report.timezone !== getSafeTimezone(timezone)) {
        await report.update({ timezone: getSafeTimezone(timezone) });
    }
    return report;
}

async function assembleReport(report, { now = new Date() } = {}) {
    if (
        report.assembly_status === 'ready' &&
        report.snapshot &&
        report.summary_text
    ) {
        return report;
    }

    const user = await User.findByPk(report.user_id, {
        attributes: ['id', 'timezone'],
    });

    await report.update({ assembly_status: 'pending' });
    await report.increment('assembly_attempts');

    try {
        // Lazy require keeps the webhook summary module's scheduler wiring
        // independent from this report ledger.
        const { buildSummary } = require('../webhooks/summary');
        const summary = await buildSummary(user, now, {
            date: report.report_date,
        });
        const timezone = getSafeTimezone(user?.timezone || report.timezone);

        await report.update({
            assembly_status: 'ready',
            assembly_error: null,
            timezone,
            title: `Daily report · ${report.report_date}`,
            summary_text: summary.text,
            snapshot: summary.data,
            assembled_at: new Date(),
        });
        return report.reload();
    } catch (error) {
        await report
            .update({
                assembly_status: 'failed',
                assembly_error: clipError(error),
            })
            .catch((persistenceError) => {
                logError(
                    'Could not record daily report assembly failure:',
                    persistenceError
                );
            });
        throw error;
    }
}

function canonicalPayload(report) {
    const data =
        report.snapshot && typeof report.snapshot === 'object'
            ? { ...report.snapshot }
            : {};
    data.date = report.report_date;
    data.timezone = report.timezone;
    data.report_uid = report.uid;
    data.event_id = report.uid;

    // The same frozen envelope identity and timestamp are used by every
    // retry/recovery row for this report.
    return dispatcher.buildPayload(report.uid, REPORT_KIND, {
        text: report.summary_text || '',
        data,
        createdAt: report.assembled_at || report.created_at || new Date(),
    });
}

async function ensureReportDelivery(report, webhook) {
    const payload = canonicalPayload(report);
    const defaults = {
        uid: uid(),
        event_key: report.uid,
        report_id: report.id,
        webhook_id: webhook.id,
        event: REPORT_KIND,
        payload,
        status: 'pending',
        next_attempt_at: new Date(),
        accepted_attempts: 0,
    };

    try {
        const [delivery, created] = await WebhookDelivery.findOrCreate({
            where: { report_id: report.id, webhook_id: webhook.id },
            defaults,
        });
        return { delivery, created };
    } catch (error) {
        // A concurrent recovery can win the unique (webhook, report) slot.
        const delivery = await WebhookDelivery.findOne({
            where: { report_id: report.id, webhook_id: webhook.id },
        });
        if (!delivery) throw error;
        return { delivery, created: false };
    }
}

async function listDailyWebhooks(userId, { uids = null } = {}) {
    const webhooks = await Webhook.findAll({
        where: { user_id: userId },
        order: [['id', 'ASC']],
    });
    return webhooks.filter(
        (webhook) =>
            isDailyWebhook(webhook) &&
            (!Array.isArray(uids) ||
                uids.length === 0 ||
                uids.includes(webhook.uid))
    );
}

async function getReportDetail(userId, reportUid) {
    const report = await DailyReport.findOne({
        where: { uid: String(reportUid || ''), user_id: userId },
    });
    if (!report) throw new NotFoundError('Daily report not found');

    const [webhooks, deliveries] = await Promise.all([
        Webhook.findAll({
            where: { user_id: userId },
            order: [['id', 'ASC']],
        }),
        WebhookDelivery.findAll({
            where: { report_id: report.id },
            include: [{ model: Webhook, as: 'Webhook' }],
            order: [['id', 'ASC']],
        }),
    ]);
    const view = summarizeReport(report, {
        webhooks: webhooks.filter(isDailyWebhook),
        deliveries,
    });

    return {
        ...view,
        summary_text: report?.summary_text || null,
        snapshot: report?.snapshot || null,
    };
}

async function listTimeline(userId, { days = DEFAULT_DAYS } = {}) {
    const requestedDays = Number.parseInt(days, 10);
    const windowDays = Number.isFinite(requestedDays)
        ? Math.min(MAX_DAYS, Math.max(1, requestedDays))
        : DEFAULT_DAYS;

    const user = await User.findByPk(userId, {
        attributes: ['id', 'timezone'],
    });
    const timezone = getSafeTimezone(user?.timezone);
    const now = new Date();
    const today = localDateFor(user, now);
    const dates = Array.from({ length: windowDays }, (_, index) =>
        moment
            .tz(now, timezone)
            .subtract(windowDays - 1 - index, 'days')
            .format('YYYY-MM-DD')
    );

    const [reports, allWebhooks] = await Promise.all([
        DailyReport.findAll({
            where: {
                user_id: userId,
                kind: REPORT_KIND,
                report_date: { [Op.in]: dates },
            },
            order: [['report_date', 'DESC']],
        }),
        Webhook.findAll({
            where: { user_id: userId },
            order: [['id', 'ASC']],
        }),
    ]);

    const dailyWebhooks = allWebhooks.filter(isDailyWebhook);
    const reportIds = reports.map((report) => report.id);
    const deliveries = reportIds.length
        ? await WebhookDelivery.findAll({
              where: { report_id: { [Op.in]: reportIds } },
              include: [{ model: Webhook, as: 'Webhook' }],
              order: [['id', 'ASC']],
          })
        : [];

    const reportsByDate = new Map(
        reports.map((report) => [report.report_date, report])
    );
    const deliveriesByReport = new Map();
    for (const delivery of deliveries) {
        const list = deliveriesByReport.get(delivery.report_id) || [];
        list.push(delivery);
        deliveriesByReport.set(delivery.report_id, list);
    }

    const timeline = dates
        .slice()
        .reverse()
        .map((date) => {
            const report = reportsByDate.get(date) || null;
            const dateWebhooks = dailyWebhooks.filter((webhook) => {
                const createdDate = moment(webhook.created_at)
                    .tz(timezone)
                    .format('YYYY-MM-DD');
                return createdDate <= date;
            });
            return summarizeReport(report, {
                webhooks: dateWebhooks,
                deliveries: report
                    ? deliveriesByReport.get(report.id) || []
                    : [],
            });
        });

    return {
        timezone,
        today,
        days: windowDays,
        reports: timeline,
    };
}

async function recoverReport(
    userId,
    reportUid,
    { webhookUids = null, deliver = true } = {}
) {
    const report = await DailyReport.findOne({
        where: { uid: String(reportUid || ''), user_id: userId },
    });
    if (!report) throw new NotFoundError('Daily report not found');

    await assembleReport(report);

    const uids = Array.isArray(webhookUids)
        ? webhookUids.map((value) => String(value)).filter(Boolean)
        : null;
    const webhooks = await listDailyWebhooks(userId, { uids });
    if (uids && uids.length > 0 && webhooks.length === 0) {
        throw new ValidationError(
            'No daily-summary endpoint matches the selected recipients.'
        );
    }

    const deliveries = [];
    for (const webhook of webhooks) {
        const { delivery } = await ensureReportDelivery(report, webhook);
        if (delivery.status !== 'delivered') {
            await delivery.update({
                status: 'pending',
                next_attempt_at: new Date(),
            });
        }
        deliveries.push(delivery);
    }

    if (deliver) {
        await Promise.allSettled(
            deliveries.map((delivery) =>
                delivery.status === 'delivered'
                    ? Promise.resolve(delivery)
                    : dispatcher.deliver(delivery.id)
            )
        );
    }

    return getReportDetail(userId, report.uid);
}

async function recoverDate(userId, date, options = {}) {
    if (!isValidLocalDate(date)) {
        throw new ValidationError('Enter a local date as YYYY-MM-DD.');
    }

    const user = await User.findByPk(userId, {
        attributes: ['id', 'timezone'],
    });
    const timezone = getSafeTimezone(user?.timezone);
    const today = localDateFor(user);
    if (date > today) {
        throw new ValidationError('A future daily report cannot be recovered.');
    }

    const report = await findOrCreateReport(userId, date, timezone);
    return recoverReport(userId, report.uid, options);
}

async function processScheduledSummaries({ now = new Date() } = {}) {
    const hooks = await Webhook.findAll({
        where: { enabled: true },
        attributes: [
            'id',
            'uid',
            'user_id',
            'events',
            'summary_hour',
            'last_summary_on',
        ],
        include: [
            {
                model: User,
                as: 'User',
                attributes: ['id', 'timezone'],
            },
        ],
    });

    let summariesQueued = 0;
    const processed = [];

    for (const hook of hooks) {
        if (!isDailyWebhook(hook) || !hook.User) continue;

        const timezone = getSafeTimezone(hook.User.timezone);
        const local = moment.tz(now, timezone);
        const date = local.format('YYYY-MM-DD');
        if (local.hour() !== hook.summary_hour) continue;
        if (hook.last_summary_on === date) continue;

        try {
            const {
                hasFeature,
            } = require('../../services/entitlementsService');
            if (!(await hasFeature(hook.user_id, 'webhooks'))) continue;

            const report = await findOrCreateReport(
                hook.user_id,
                date,
                timezone
            );
            await assembleReport(report, { now });

            const { delivery } = await ensureReportDelivery(report, hook);
            if (delivery.status !== 'delivered') {
                await delivery.update({
                    status: 'pending',
                    next_attempt_at: new Date(),
                });
                dispatcher.scheduleDelivery(delivery.id);
            }

            // The schedule cursor advances only after assembly and queueing
            // have a durable report/delivery ledger. Delivery success is
            // tracked separately on the delivery row.
            await hook.update({ last_summary_on: date });
            summariesQueued += 1;
            processed.push({
                report_uid: report.uid,
                date,
                webhook_uid: hook.uid,
                delivery_uid: delivery.uid,
                delivery_status: delivery.status,
            });
        } catch (error) {
            logError(
                `Failed to assemble/queue daily summary for webhook ${hook.uid}:`,
                error
            );
        }
    }

    return { summariesQueued, processed };
}

module.exports = {
    REPORT_KIND,
    listTimeline,
    getReportDetail,
    recoverReport,
    recoverDate,
    processScheduledSummaries,
    summarizeReport,
    assembleReport,
    canonicalPayload,
};
