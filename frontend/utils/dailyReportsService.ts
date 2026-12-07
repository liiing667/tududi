import { getApiPath } from '../config/paths';
import { getCsrfToken } from './csrfService';

export type DailyReportState =
    | 'not_generated'
    | 'generation_failed'
    | 'pending_delivery'
    | 'confirmed';

export type DailyRecipientState =
    | 'missing'
    | 'pending'
    | 'sending'
    | 'confirmed'
    | 'failed';

export interface DailyReportRecipient {
    webhook_uid: string | null;
    webhook_name: string;
    host: string | null;
    enabled: boolean;
    disabled_reason: string | null;
    disabled_at: string | null;
    disabled_failure_count: number | null;
    failure_count: number;
    last_delivery_at: string | null;
    last_delivery_status: 'delivered' | 'failed' | null;
    delivery_uid: string | null;
    event_key: string | null;
    status: 'pending' | 'sending' | 'delivered' | 'failed' | 'missing';
    state: DailyRecipientState;
    attempts: number;
    accepted_attempts: number;
    response_status: number | null;
    error: string | null;
    created_at: string | null;
    delivered_at: string | null;
    confirmed_at: string | null;
    next_attempt_at: string | null;
}

export interface DailyReport {
    uid: string | null;
    event_uid: string | null;
    report_date: string | null;
    timezone: string;
    kind: string;
    assembly_status: 'missing' | 'pending' | 'ready' | 'failed';
    assembly_attempts: number;
    assembly_error: string | null;
    title: string | null;
    summary_excerpt: string | null;
    generated_at: string | null;
    created_at: string | null;
    updated_at: string | null;
    state: DailyReportState;
    delivery_state:
        | 'not_generated'
        | 'no_recipients'
        | 'pending'
        | 'confirmed'
        | 'failed'
        | 'partial_failed';
    recipient_count: number;
    confirmed_count: number;
    pending_count: number;
    failed_count: number;
    recipients: DailyReportRecipient[];
    summary_text?: string | null;
    snapshot?: Record<string, unknown> | null;
}

export interface DailyReportTimeline {
    timezone: string;
    today: string;
    days: number;
    reports: DailyReport[];
}

const readError = async (response: Response, fallback: string) => {
    const data = await response.json().catch(() => ({}));
    return data.error || data.message || fallback;
};

const request = async <T>(
    path: string,
    method: 'GET' | 'POST',
    fallback: string,
    body?: unknown
): Promise<T> => {
    const response = await fetch(getApiPath(path), {
        method,
        credentials: 'include',
        headers: {
            ...(body !== undefined
                ? { 'Content-Type': 'application/json' }
                : {}),
            ...(method === 'POST'
                ? { 'x-csrf-token': await getCsrfToken() }
                : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) {
        throw new Error(await readError(response, fallback));
    }
    return response.json() as Promise<T>;
};

export const listDailyReports = (days = 14) =>
    request<DailyReportTimeline>(
        `daily-reports?days=${encodeURIComponent(String(days))}`,
        'GET',
        'Could not load daily report records'
    );

export const getDailyReport = (uid: string) =>
    request<DailyReport>(
        `daily-reports/${encodeURIComponent(uid)}`,
        'GET',
        'Could not load the daily report'
    );

export const recoverDailyReport = (uid: string, webhookUids?: string[]) =>
    request<DailyReport>(
        `daily-reports/${encodeURIComponent(uid)}/recover`,
        'POST',
        'Could not recover the daily report',
        { webhook_uids: webhookUids }
    );

export const recoverDailyReportDate = (date: string, webhookUids?: string[]) =>
    request<DailyReport>(
        'daily-reports/recover-date',
        'POST',
        'Could not generate or recover the local-date report',
        { date, webhook_uids: webhookUids }
    );
