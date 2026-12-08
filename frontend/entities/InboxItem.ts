import { InboxAttachment } from './Attachment';

export interface InboxItem {
    id?: number;
    uid?: string;
    content: string;
    title?: string | null;
    status?: string; // 'added' | 'processed' | 'deleted' | 'trashed'
    source?: string; // 'telegram'
    created_at?: string;
    updated_at?: string;
    attachments?: InboxAttachment[];
    conversion_status?: 'partial' | 'completed' | string | null;
    target_type?: 'task' | 'note' | 'project' | string | null;
    target_uid?: string | null;
    conversion_attempts?: number;
    last_conversion_error?: string | null;
    conversion_history?: unknown[];
}
