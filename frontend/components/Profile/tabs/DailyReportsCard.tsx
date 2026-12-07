import React from 'react';
import { useTranslation } from 'react-i18next';
import {
    ArrowPathIcon,
    CheckCircleIcon,
    ClockIcon,
    DocumentTextIcon,
    ExclamationTriangleIcon,
    PlayIcon,
} from '@heroicons/react/24/outline';
import {
    DailyReport,
    DailyReportRecipient,
    DailyReportTimeline,
    listDailyReports,
    recoverDailyReport,
    recoverDailyReportDate,
} from '../../../utils/dailyReportsService';
import {
    retryWebhookDelivery,
    updateWebhook,
} from '../../../utils/webhooksService';

const cardClass = 'mt-8 rounded-lg bg-gray-50 dark:bg-gray-800/50 p-4';
const smallButton =
    'inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md text-gray-700 dark:text-gray-200 bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 disabled:opacity-40 disabled:cursor-not-allowed transition-colors';
const primaryButton =
    'inline-flex items-center gap-1 px-3 py-1.5 text-sm font-medium rounded-md text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors';

function StateBadge({ report }: { report: DailyReport }) {
    const { t } = useTranslation();
    const map = {
        not_generated: {
            className:
                'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-200',
            label: t(
                'notifications.dailyReports.state.notGenerated',
                'Not generated'
            ),
            icon: <DocumentTextIcon className="h-3.5 w-3.5" />,
        },
        generation_failed: {
            className:
                'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200',
            label: t(
                'notifications.dailyReports.state.generationFailed',
                'Generation failed'
            ),
            icon: <ExclamationTriangleIcon className="h-3.5 w-3.5" />,
        },
        pending_delivery: {
            className:
                'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200',
            label: t(
                'notifications.dailyReports.state.pendingDelivery',
                'Pending delivery'
            ),
            icon: <ClockIcon className="h-3.5 w-3.5" />,
        },
        confirmed: {
            className:
                'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-200',
            label: t('notifications.dailyReports.state.confirmed', 'Confirmed'),
            icon: <CheckCircleIcon className="h-3.5 w-3.5" />,
        },
    } as const;
    const current = map[report.state];
    return (
        <span
            data-testid={`daily-report-status-${report.report_date || 'unknown'}`}
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold ${current.className}`}
        >
            {current.icon}
            {current.label}
        </span>
    );
}

function RecipientRow({
    report,
    recipient,
    busyKey,
    onRetryDelivery,
    onReenable,
    onQueueRecipient,
}: {
    report: DailyReport;
    recipient: DailyReportRecipient;
    busyKey: string | null;
    onRetryDelivery: (recipient: DailyReportRecipient) => void;
    onReenable: (recipient: DailyReportRecipient) => void;
    onQueueRecipient: (recipient: DailyReportRecipient) => void;
}) {
    const { t } = useTranslation();
    const key = `recipient:${recipient.webhook_uid || recipient.delivery_uid || recipient.webhook_name}`;
    const busy =
        busyKey === key || busyKey === `delivery:${recipient.delivery_uid}`;
    const rowBusy = busyKey !== null;
    const stateLabel =
        recipient.state === 'confirmed'
            ? t('notifications.dailyReports.recipient.confirmed', 'Confirmed')
            : recipient.state === 'failed'
              ? t('notifications.dailyReports.recipient.failed', 'Failed')
              : recipient.state === 'sending'
                ? t('notifications.dailyReports.recipient.sending', 'Sending')
                : recipient.state === 'missing'
                  ? t(
                        'notifications.dailyReports.recipient.missing',
                        'Not queued'
                    )
                  : t(
                        'notifications.dailyReports.recipient.pending',
                        'Waiting'
                    );
    const stateClass =
        recipient.state === 'confirmed'
            ? 'text-green-700 dark:text-green-400'
            : recipient.state === 'failed'
              ? 'text-red-700 dark:text-red-400'
              : 'text-amber-700 dark:text-amber-400';
    const disabled =
        !recipient.enabled && recipient.disabled_reason === 'failures';

    return (
        <li
            data-testid={`daily-recipient-${recipient.webhook_uid || recipient.delivery_uid || 'unknown'}`}
            className="rounded-md border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-3"
        >
            <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                    <p className="text-sm font-medium text-gray-900 dark:text-gray-100 truncate">
                        {recipient.webhook_name}
                        {recipient.host && (
                            <span className="ml-2 text-xs font-normal text-gray-500 dark:text-gray-400">
                                {recipient.host}
                            </span>
                        )}
                    </p>
                    <p className={`mt-0.5 text-xs font-semibold ${stateClass}`}>
                        {stateLabel}
                        {recipient.response_status
                            ? ` · HTTP ${recipient.response_status}`
                            : ''}
                    </p>
                    <p className="mt-1 break-all font-mono text-[11px] text-gray-500 dark:text-gray-400">
                        {t(
                            'notifications.dailyReports.eventIdentity',
                            'Event ID'
                        )}
                        :{' '}
                        <span data-testid="daily-recipient-event-id">
                            {recipient.event_key || report.event_uid || '—'}
                        </span>
                    </p>
                    <p className="mt-1 text-[11px] text-gray-500 dark:text-gray-400">
                        {t('notifications.dailyReports.attempts', 'Attempts')}:{' '}
                        {recipient.attempts} ·{' '}
                        {t(
                            'notifications.dailyReports.receiptsRecorded',
                            'Receipts recorded'
                        )}
                        : {recipient.accepted_attempts}
                        {recipient.delivered_at &&
                            ` · ${new Date(recipient.delivered_at).toLocaleString()}`}
                    </p>
                    {recipient.error && (
                        <p className="mt-1 text-xs text-red-700 dark:text-red-400">
                            {recipient.error}
                        </p>
                    )}
                    {disabled && (
                        <p
                            data-testid="endpoint-disable-basis"
                            className="mt-1 rounded bg-red-50 px-2 py-1 text-xs text-red-800 dark:bg-red-900/30 dark:text-red-200"
                        >
                            {t(
                                'notifications.dailyReports.disabledBasis',
                                'Auto-disabled after {{count}} consecutive failures{{at}}.',
                                {
                                    count:
                                        recipient.disabled_failure_count ||
                                        recipient.failure_count ||
                                        10,
                                    at: recipient.disabled_at
                                        ? ` at ${new Date(recipient.disabled_at).toLocaleString()}`
                                        : '',
                                }
                            )}
                        </p>
                    )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                    {disabled && recipient.webhook_uid && (
                        <button
                            type="button"
                            className={smallButton}
                            disabled={busy || rowBusy}
                            onClick={() => onReenable(recipient)}
                            data-testid="reenable-endpoint"
                        >
                            {t(
                                'notifications.dailyReports.reenable',
                                'Re-enable endpoint'
                            )}
                        </button>
                    )}
                    {recipient.delivery_uid &&
                        recipient.state !== 'confirmed' &&
                        recipient.webhook_uid && (
                            <button
                                type="button"
                                className={smallButton}
                                disabled={busy || rowBusy}
                                onClick={() => onRetryDelivery(recipient)}
                                data-testid="retry-delivery"
                            >
                                <ArrowPathIcon className="h-3.5 w-3.5" />
                                {t(
                                    'notifications.dailyReports.retryDelivery',
                                    'Recover delivery'
                                )}
                            </button>
                        )}
                    {!recipient.delivery_uid && recipient.webhook_uid && (
                        <button
                            type="button"
                            className={smallButton}
                            disabled={busy || rowBusy}
                            onClick={() => onQueueRecipient(recipient)}
                            data-testid="queue-recipient"
                        >
                            <PlayIcon className="h-3.5 w-3.5" />
                            {t(
                                'notifications.dailyReports.queueRecipient',
                                'Queue this endpoint'
                            )}
                        </button>
                    )}
                </div>
            </div>
        </li>
    );
}

const DailyReportsCard: React.FC = () => {
    const { t } = useTranslation();
    const [timeline, setTimeline] = React.useState<DailyReportTimeline | null>(
        null
    );
    const [loading, setLoading] = React.useState(true);
    const [loadError, setLoadError] = React.useState<string | null>(null);
    const [expanded, setExpanded] = React.useState<Record<string, boolean>>({});
    const [busyKey, setBusyKey] = React.useState<string | null>(null);
    const [message, setMessage] = React.useState<{
        ok: boolean;
        text: string;
    } | null>(null);

    const load = React.useCallback(async () => {
        try {
            const data = await listDailyReports(14);
            setTimeline(data);
            setLoadError(null);
        } catch (error) {
            setLoadError((error as Error).message);
        } finally {
            setLoading(false);
        }
    }, []);

    React.useEffect(() => {
        load();
    }, [load]);

    const runAction = async (
        key: string,
        action: () => Promise<unknown>,
        successText: string,
        expandKey?: string
    ) => {
        setBusyKey(key);
        setMessage(null);
        try {
            await action();
            await load();
            if (expandKey) {
                setExpanded((prev) => ({ ...prev, [expandKey]: true }));
            }
            setMessage({ ok: true, text: successText });
        } catch (error) {
            setMessage({ ok: false, text: (error as Error).message });
        } finally {
            setBusyKey(null);
        }
    };

    const handleRecoverReport = (report: DailyReport) => {
        const key = `report:${report.uid || report.report_date}`;
        if (report.uid) {
            return runAction(
                key,
                () => recoverDailyReport(report.uid as string),
                t(
                    'notifications.dailyReports.recovered',
                    'Daily report recovery finished.'
                ),
                report.report_date || report.uid
            );
        }
        return runAction(
            key,
            () => recoverDailyReportDate(report.report_date as string),
            t(
                'notifications.dailyReports.generated',
                'Daily report generated and queued.'
            ),
            report.report_date || undefined
        );
    };

    const handleQueueRecipient = (
        report: DailyReport,
        recipient: DailyReportRecipient
    ) => {
        if (!recipient.webhook_uid) return;
        const key = `queue:${recipient.webhook_uid}`;
        if (report.uid) {
            return runAction(
                key,
                () =>
                    recoverDailyReport(report.uid as string, [
                        recipient.webhook_uid as string,
                    ]),
                t(
                    'notifications.dailyReports.recipientQueued',
                    'Endpoint recovery finished.'
                ),
                report.report_date || report.uid
            );
        }
        return runAction(
            key,
            () =>
                recoverDailyReportDate(report.report_date as string, [
                    recipient.webhook_uid as string,
                ]),
            t(
                'notifications.dailyReports.recipientQueued',
                'Endpoint recovery finished.'
            ),
            report.report_date || undefined
        );
    };

    const handleRetryDelivery = (recipient: DailyReportRecipient) => {
        if (!recipient.webhook_uid || !recipient.delivery_uid) return;
        return runAction(
            `delivery:${recipient.delivery_uid}`,
            async () => {
                const result = await retryWebhookDelivery(
                    recipient.webhook_uid as string,
                    recipient.delivery_uid as string
                );
                if (result.status === 'failed') {
                    throw new Error(
                        result.error ||
                            'The receiver did not accept the delivery.'
                    );
                }
                return result;
            },
            t(
                'notifications.dailyReports.deliveryRecovered',
                'Delivery recovered with the same event identity.'
            )
        );
    };

    const handleReenable = (recipient: DailyReportRecipient) =>
        runAction(
            `reenable:${recipient.webhook_uid}`,
            () =>
                updateWebhook(recipient.webhook_uid as string, {
                    enabled: true,
                }),
            t(
                'notifications.dailyReports.endpointReenabled',
                'Endpoint turned back on; consecutive-failure basis cleared.'
            )
        );

    return (
        <section
            className={cardClass}
            data-testid="daily-reports-card"
            aria-labelledby="daily-reports-title"
        >
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                    <h4
                        id="daily-reports-title"
                        className="text-sm font-semibold text-gray-900 dark:text-gray-100"
                    >
                        {t(
                            'notifications.dailyReports.title',
                            'Daily report records'
                        )}
                    </h4>
                    <p className="mt-0.5 max-w-2xl text-xs text-gray-600 dark:text-gray-400">
                        {t(
                            'notifications.dailyReports.description',
                            'Assembly and delivery are separate ledgers. Recover a missed local-date report or one endpoint without changing its stable event identity.'
                        )}
                    </p>
                </div>
                <button
                    type="button"
                    className={smallButton}
                    onClick={load}
                    disabled={loading}
                >
                    <ArrowPathIcon
                        className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
                    />
                    {t('common.refresh', 'Refresh')}
                </button>
            </div>

            <div className="mt-3 flex flex-wrap gap-2 text-[11px]">
                <span className="inline-flex items-center gap-1 rounded-full bg-gray-100 px-2 py-1 text-gray-700 dark:bg-gray-700 dark:text-gray-200">
                    <DocumentTextIcon className="h-3.5 w-3.5" />
                    {t(
                        'notifications.dailyReports.legendNotGenerated',
                        'Not generated'
                    )}
                </span>
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-1 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200">
                    <ClockIcon className="h-3.5 w-3.5" />
                    {t(
                        'notifications.dailyReports.legendPending',
                        'Pending delivery'
                    )}
                </span>
                <span className="inline-flex items-center gap-1 rounded-full bg-green-100 px-2 py-1 text-green-800 dark:bg-green-900/40 dark:text-green-200">
                    <CheckCircleIcon className="h-3.5 w-3.5" />
                    {t(
                        'notifications.dailyReports.legendConfirmed',
                        'Confirmed'
                    )}
                </span>
            </div>

            {loadError && (
                <p
                    role="alert"
                    className="mt-3 text-sm text-red-700 dark:text-red-400"
                >
                    {loadError}
                </p>
            )}
            {loading && !timeline && (
                <p className="mt-4 text-xs text-gray-500 dark:text-gray-400">
                    {t('common.loading', 'Loading...')}
                </p>
            )}

            {timeline && timeline.reports.length > 0 && (
                <ul
                    className="mt-4 space-y-3"
                    data-testid="daily-report-timeline"
                >
                    {timeline.reports.map((report) => {
                        const isOpen =
                            !!expanded[report.report_date || report.uid || ''];
                        const rowKey =
                            report.report_date || report.uid || 'unknown';
                        const actionKey = `report:${report.uid || report.report_date}`;
                        const busy = busyKey === actionKey;
                        const canRecover =
                            report.state !== 'confirmed' ||
                            report.failed_count > 0;
                        return (
                            <li
                                key={rowKey}
                                className="rounded-md bg-white dark:bg-gray-800 p-3"
                                data-testid="daily-report-row"
                            >
                                <div className="flex flex-wrap items-start justify-between gap-3">
                                    <div className="min-w-0">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <p className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                                                {report.report_date}
                                            </p>
                                            <StateBadge report={report} />
                                            {report.delivery_state ===
                                                'partial_failed' && (
                                                <span className="text-xs font-semibold text-red-700 dark:text-red-400">
                                                    {report.confirmed_count}/
                                                    {report.recipient_count}{' '}
                                                    {t(
                                                        'notifications.dailyReports.confirmedOf',
                                                        'confirmed'
                                                    )}
                                                </span>
                                            )}
                                        </div>
                                        <p className="mt-1 break-all font-mono text-[11px] text-gray-500 dark:text-gray-400">
                                            {t(
                                                'notifications.dailyReports.eventIdentity',
                                                'Event ID'
                                            )}
                                            :{' '}
                                            <span data-testid="daily-report-event-id">
                                                {report.event_uid ||
                                                    t(
                                                        'notifications.dailyReports.notCreatedYet',
                                                        'created on recovery'
                                                    )}
                                            </span>
                                        </p>
                                        {report.assembly_error && (
                                            <p
                                                data-testid="daily-report-assembly-error"
                                                className="mt-1 max-w-2xl text-xs text-red-700 dark:text-red-400"
                                            >
                                                {t(
                                                    'notifications.dailyReports.assemblyFailed',
                                                    'Assembly failed'
                                                )}
                                                : {report.assembly_error}
                                                {report.assembly_attempts > 1 &&
                                                    ` (${report.assembly_attempts})`}
                                            </p>
                                        )}
                                        {report.summary_excerpt && isOpen && (
                                            <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-gray-50 p-2 text-[11px] text-gray-700 dark:bg-gray-900/40 dark:text-gray-300">
                                                {report.summary_excerpt}
                                            </pre>
                                        )}
                                    </div>
                                    <div className="flex flex-wrap gap-1.5">
                                        {canRecover && (
                                            <button
                                                type="button"
                                                className={primaryButton}
                                                disabled={
                                                    busy || busyKey !== null
                                                }
                                                onClick={() =>
                                                    handleRecoverReport(report)
                                                }
                                                data-testid="recover-daily-report"
                                            >
                                                <ArrowPathIcon className="h-4 w-4" />
                                                {report.assembly_status ===
                                                    'failed' ||
                                                report.assembly_status ===
                                                    'pending' ||
                                                report.assembly_status ===
                                                    'missing'
                                                    ? t(
                                                          'notifications.dailyReports.generateAndSend',
                                                          'Fix & resend'
                                                      )
                                                    : t(
                                                          'notifications.dailyReports.recoverMissed',
                                                          'Recover missed sends'
                                                      )}
                                            </button>
                                        )}
                                        <button
                                            type="button"
                                            className={smallButton}
                                            onClick={() =>
                                                setExpanded((prev) => ({
                                                    ...prev,
                                                    [rowKey]: !isOpen,
                                                }))
                                            }
                                            aria-expanded={isOpen}
                                            data-testid="toggle-daily-report-details"
                                        >
                                            {isOpen
                                                ? t(
                                                      'common.hideDetails',
                                                      'Hide details'
                                                  )
                                                : t(
                                                      'notifications.dailyReports.details',
                                                      'Delivery details'
                                                  )}
                                        </button>
                                    </div>
                                </div>

                                {isOpen && (
                                    <div className="mt-3">
                                        {report.recipients.length === 0 ? (
                                            <p className="text-xs text-gray-500 dark:text-gray-400">
                                                {t(
                                                    'notifications.dailyReports.noRecipients',
                                                    'No daily-summary endpoint is configured for this date.'
                                                )}
                                            </p>
                                        ) : (
                                            <ul className="space-y-2">
                                                {report.recipients.map(
                                                    (recipient) => (
                                                        <RecipientRow
                                                            key={
                                                                recipient.webhook_uid ||
                                                                recipient.delivery_uid ||
                                                                recipient.webhook_name
                                                            }
                                                            report={report}
                                                            recipient={
                                                                recipient
                                                            }
                                                            busyKey={busyKey}
                                                            onRetryDelivery={
                                                                handleRetryDelivery
                                                            }
                                                            onReenable={
                                                                handleReenable
                                                            }
                                                            onQueueRecipient={(
                                                                r
                                                            ) =>
                                                                handleQueueRecipient(
                                                                    report,
                                                                    r
                                                                )
                                                            }
                                                        />
                                                    )
                                                )}
                                            </ul>
                                        )}
                                    </div>
                                )}
                            </li>
                        );
                    })}
                </ul>
            )}

            {message && (
                <p
                    role="status"
                    className={`mt-3 text-sm ${message.ok ? 'text-green-700 dark:text-green-400' : 'text-red-700 dark:text-red-400'}`}
                    data-testid="daily-reports-message"
                >
                    {message.text}
                </p>
            )}
        </section>
    );
};

export default DailyReportsCard;
