import React, { useState, useEffect, useRef } from 'react';
import { InboxItem } from '../../entities/InboxItem';
import { useTranslation } from 'react-i18next';
import { XMarkIcon } from '@heroicons/react/24/outline';
import { Task } from '../../entities/Task';
import { Project } from '../../entities/Project';
import { Note } from '../../entities/Note';
import ConfirmDialog from '../Shared/ConfirmDialog';
import InboxItemAttachments from './InboxItemAttachments';
import QuickCaptureInput, {
    QuickCaptureInputHandle,
} from './QuickCaptureInput';
import type { InboxConversionKind } from '../../utils/inboxConversion';
import { analyzeInboxText } from '../../utils/inboxService';
import { carriedTokens, withCarried } from '../../utils/carriedTokens';
import { QUOTED_NAME_NONEMPTY, readTokenName } from '../../utils/inboxTokens';

interface InboxItemDetailProps {
    item: InboxItem;
    onDelete: (uid: string) => void;
    onUpdate?: (uid: string, newContent: string) => Promise<void>;
    openTaskModal: (task: Task, inboxItemUid?: string) => void;
    openProjectModal: (project: Project | null, inboxItemUid?: string) => void;
    openNoteModal: (note: Note | null, inboxItemUid?: string) => void;
    projects: Project[];
    isNew?: boolean;
    onEditingChange?: (editing: boolean) => void;
    onRequestConversion?: (item: InboxItem, kind: InboxConversionKind) => void;
}

const InboxItemDetail: React.FC<InboxItemDetailProps> = ({
    item,
    onDelete,
    onUpdate,
    openTaskModal,
    openProjectModal,
    openNoteModal,
    projects,
    isNew = false,
    onEditingChange,
    onRequestConversion,
}) => {
    const { t } = useTranslation();
    const [showConfirmDialog, setShowConfirmDialog] = useState(false);
    const [isEditing, setIsEditing] = useState(false);
    // The edit box opens with the cleaned title (tokens like #tag, ~area,
    // dates and @person removed). Null until the analysis returns. The
    // removed words are carried: shown as badges and kept when saved.
    const [cleanedEditText, setCleanedEditText] = useState<string | null>(null);
    const [carriedEditText, setCarriedEditText] = useState('');
    const containerRef = useRef<HTMLDivElement>(null);
    const composerRef = useRef<QuickCaptureInputHandle>(null);

    useEffect(() => {
        onEditingChange?.(isEditing);
    }, [isEditing]);

    useEffect(() => {
        if (!isEditing) {
            setCleanedEditText(null);
            setCarriedEditText('');
            return;
        }
        let cancelled = false;
        analyzeInboxText(fullContent)
            .then((result) => {
                const cleaned = result?.cleaned_content?.trim();
                if (cancelled || !cleaned) return;
                setCleanedEditText(cleaned);
                setCarriedEditText(carriedTokens(fullContent, cleaned));
            })
            .catch(() => {});
        return () => {
            cancelled = true;
        };
        // Only when the editor opens; the text is read once for that session.
    }, [isEditing]);

    // Tell the list in the same render that this item is opening, so its
    // rounded corners and background change together with the card.
    const startEditing = () => {
        setIsEditing(true);
        onEditingChange?.(true);
    };

    useEffect(() => {
        if (!isEditing) return;

        const handleClickOutside = (event: MouseEvent) => {
            if (
                containerRef.current &&
                !containerRef.current.contains(event.target as Node)
            ) {
                if (composerRef.current) {
                    void composerRef.current.submit();
                } else {
                    setIsEditing(false);
                }
            }
        };

        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                setIsEditing(false);
            }
        };

        document.addEventListener('mousedown', handleClickOutside);
        document.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, [isEditing]);

    // Remove a raw token (e.g. "#tag" or "+project") from the item text and save
    const removeTokenFromText = async (raw: string) => {
        if (!onUpdate || item.uid === undefined) return;
        const newText = (item.content || '')
            .replace(raw, '')
            .replace(/ {2,}/g, ' ')
            .trim();
        await onUpdate(item.uid, newText);
    };

    // ── Derived values ────────────────────────────────────────────────────────

    const fullContent = item.content || '';
    const displayText =
        item.title && item.title.trim().length > 0 ? item.title : fullContent;
    const baseContent = fullContent || displayText;
    // Items captured through the API can end up with blank content; without a
    // placeholder the row renders as an invisible strip that cannot be clicked.
    const isBlank = displayText.trim().length === 0;

    const extraLineCount =
        displayText.split('\n').filter((l) => l.trim().length > 0).length - 1;

    // ── Inline text segment renderer ──────────────────────────────────────────
    // Parses the first line into plain-text + tag chip + project chip segments

    const renderInlineSegments = (text: string): React.ReactNode => {
        // Only render the first line for the preview
        const firstLine = text.split('\n')[0];
        // Quoted names keep their quotes in the match and are read with
        // readTokenName, so they split the same way as everywhere else.
        const re = new RegExp(
            String.raw`#([\w-]+)|\+(?:(${QUOTED_NAME_NONEMPTY})|(\w+))|(?<!\S)@(?:(${QUOTED_NAME_NONEMPTY})|([\w.'-]*\w))|(?<!\S)~(?:(${QUOTED_NAME_NONEMPTY})|([\w.'-]*\w))`,
            'gu'
        );
        const nodes: React.ReactNode[] = [];
        let last = 0;
        let m: RegExpExecArray | null;
        let idx = 0;

        while ((m = re.exec(firstLine)) !== null) {
            if (m.index > last) {
                nodes.push(
                    <span key={`t-${idx}`}>
                        {firstLine.slice(last, m.index)}
                    </span>
                );
            }
            const raw = m[0];
            if (m[1]) {
                // #tag
                const tagName = m[1];
                nodes.push(
                    <span
                        key={`tag-${idx}`}
                        className="inline-flex items-center gap-0.5 mx-0.5 align-middle text-[11px] font-semibold leading-none text-blue-700 dark:text-blue-300 bg-blue-100/70 dark:bg-blue-400/10 rounded-full px-2 py-[3px]"
                    >
                        #{tagName}
                        <button
                            type="button"
                            onClick={(e) => {
                                e.stopPropagation();
                                void removeTokenFromText(raw);
                            }}
                            className="ml-0.5 opacity-50 hover:opacity-100 transition-opacity"
                            aria-label={`Remove tag ${tagName}`}
                        >
                            ×
                        </button>
                    </span>
                );
            } else if (m[4] || m[5]) {
                // @person
                const personName = m[4] ? readTokenName(m[4]) : m[5];
                nodes.push(
                    <span
                        key={`person-${idx}`}
                        className="inline-flex items-center gap-0.5 mx-0.5 align-middle text-[11px] font-semibold leading-none text-indigo-700 dark:text-indigo-300 bg-indigo-100/70 dark:bg-indigo-400/10 rounded-full px-2 py-[3px]"
                    >
                        @{personName}
                        <button
                            type="button"
                            onClick={(e) => {
                                e.stopPropagation();
                                void removeTokenFromText(raw);
                            }}
                            className="ml-0.5 opacity-50 hover:opacity-100 transition-opacity"
                            aria-label={`Remove person ${personName}`}
                        >
                            ×
                        </button>
                    </span>
                );
            } else if (m[6] || m[7]) {
                // ~area
                const areaName = m[6] ? readTokenName(m[6]) : m[7];
                nodes.push(
                    <span
                        key={`area-${idx}`}
                        className="inline-flex items-center gap-0.5 mx-0.5 align-middle text-[11px] font-semibold leading-none text-purple-700 dark:text-purple-300 bg-purple-100/70 dark:bg-purple-400/10 rounded-full px-2 py-[3px]"
                    >
                        ~{areaName}
                        <button
                            type="button"
                            onClick={(e) => {
                                e.stopPropagation();
                                void removeTokenFromText(raw);
                            }}
                            className="ml-0.5 opacity-50 hover:opacity-100 transition-opacity"
                            aria-label={`Remove area ${areaName}`}
                        >
                            ×
                        </button>
                    </span>
                );
            } else {
                // +project
                const projectName = m[2] ? readTokenName(m[2]) : m[3];
                nodes.push(
                    <span
                        key={`proj-${idx}`}
                        className="inline-flex items-center gap-0.5 mx-0.5 align-middle text-[11px] font-semibold leading-none text-green-700 dark:text-green-300 bg-green-100/70 dark:bg-green-400/10 rounded-full px-2 py-[3px]"
                    >
                        +{projectName}
                        <button
                            type="button"
                            onClick={(e) => {
                                e.stopPropagation();
                                void removeTokenFromText(raw);
                            }}
                            className="ml-0.5 opacity-50 hover:opacity-100 transition-opacity"
                            aria-label={`Remove project ${projectName}`}
                        >
                            ×
                        </button>
                    </span>
                );
            }
            last = m.index + m[0].length;
            idx++;
        }

        if (last < firstLine.length) {
            nodes.push(
                <span key={`t-end-${idx}`}>{firstLine.slice(last)}</span>
            );
        }

        return nodes.length > 0 ? nodes : firstLine;
    };

    const handleSubmitEdit = async (text: string) => {
        if (!onUpdate || item.uid === undefined) return;
        // An untouched box saves nothing, so the stored text keeps its
        // tokens where they were.
        if (
            baseContent.trim() === text.trim() ||
            (cleanedEditText !== null &&
                withCarried(cleanedEditText, carriedEditText).trim() ===
                    text.trim())
        ) {
            setIsEditing(false);
            return;
        }
        await onUpdate(item.uid, text);
    };

    const handleDelete = () => setShowConfirmDialog(true);
    const confirmDelete = () => {
        if (item.uid !== undefined) onDelete(item.uid);
        setShowConfirmDialog(false);
    };

    // ── Edit-mode footer ──────────────────────────────────────────────────────

    const renderComposerFooter = () => (
        <>
            {item.uid && item.attachments && (
                <InboxItemAttachments
                    itemUid={item.uid}
                    attachments={item.attachments}
                />
            )}
            <div className="mt-2 flex items-center justify-between gap-2 flex-wrap h-5">
                <div className="flex items-center gap-3.5">
                    <span className="text-[11px] text-gray-400 dark:text-gray-500">
                        {t('inbox.saveAs', 'Save as')}
                    </span>
                    <button
                        type="button"
                        data-testid="inbox-convert-task"
                        onClick={() => onRequestConversion?.(item, 'task')}
                        className="text-[12px] text-blue-600 dark:text-blue-400 hover:underline transition-colors focus:outline-none"
                    >
                        {t('inbox.createTask', 'Task')}
                    </button>
                    <button
                        type="button"
                        data-testid="inbox-convert-note"
                        onClick={() => onRequestConversion?.(item, 'note')}
                        className="text-[12px] text-purple-600 dark:text-purple-400 hover:underline transition-colors focus:outline-none"
                    >
                        {t('inbox.createNote', 'Note')}
                    </button>
                    <button
                        type="button"
                        data-testid="inbox-convert-project"
                        onClick={() => onRequestConversion?.(item, 'project')}
                        className="text-[12px] text-green-600 dark:text-green-400 hover:underline transition-colors focus:outline-none"
                    >
                        {t('inbox.createProject', 'Project')}
                    </button>
                </div>
                <button
                    type="button"
                    onClick={handleDelete}
                    className="text-[12px] text-red-500 dark:text-red-400 hover:underline transition-colors focus:outline-none"
                >
                    {t('common.delete', 'Delete')}
                </button>
            </div>
        </>
    );

    // ── Render ────────────────────────────────────────────────────────────────

    return (
        <div ref={containerRef}>
            {isEditing ? (
                <QuickCaptureInput
                    ref={composerRef}
                    mode="edit"
                    initialValue={cleanedEditText ?? fullContent}
                    carriedText={
                        cleanedEditText === null ? '' : carriedEditText
                    }
                    hidePrimaryButton
                    projects={projects}
                    onSubmitOverride={handleSubmitEdit}
                    onAfterSubmit={() => setIsEditing(false)}
                    renderFooterActions={renderComposerFooter}
                    openTaskModal={openTaskModal}
                    openProjectModal={openProjectModal}
                    openNoteModal={openNoteModal}
                    cardClassName="mb-0 !rounded-none !shadow-none"
                    multiline={true}
                />
            ) : (
                /* ── Flat row (no card, no shadow) ─────────────────────────── */
                <div
                    className={`group flex items-start gap-2.5 px-4 py-3 cursor-pointer${
                        isNew ? ' animate-inbox-row-in' : ''
                    }`}
                    onClick={startEditing}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            startEditing();
                        }
                    }}
                >
                    {/* Text content */}
                    <div className="flex-1 min-w-0">
                        <p className="text-[15px] font-normal tracking-tight text-gray-900 dark:text-gray-100 leading-snug break-words">
                            {isBlank ? (
                                <span className="italic text-gray-400 dark:text-gray-500">
                                    {t('inbox.emptyItem', '(Empty item)')}
                                </span>
                            ) : (
                                renderInlineSegments(displayText)
                            )}
                            {extraLineCount > 0 && (
                                <span className="ml-2 text-xs font-normal text-gray-400 dark:text-gray-500">
                                    +{extraLineCount}{' '}
                                    {extraLineCount === 1
                                        ? t('inbox.line', 'line')
                                        : t('inbox.lines', 'lines')}
                                </span>
                            )}
                        </p>
                        {item.uid && item.attachments && (
                            <InboxItemAttachments
                                itemUid={item.uid}
                                attachments={item.attachments}
                            />
                        )}
                    </div>

                    {/* Delete button – visible only on hover */}
                    <button
                        type="button"
                        onClick={(e) => {
                            e.stopPropagation();
                            handleDelete();
                        }}
                        className="flex-shrink-0 mt-0.5 flex items-center justify-center w-5 h-5 rounded text-gray-300 dark:text-gray-600 hover:text-red-400 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20 opacity-0 group-hover:opacity-100 transition-all"
                        aria-label={t('common.delete', 'Delete')}
                    >
                        <XMarkIcon className="h-3.5 w-3.5" />
                    </button>
                </div>
            )}

            {showConfirmDialog && (
                <ConfirmDialog
                    title={t('inbox.deleteConfirmTitle', 'Delete Item')}
                    message={t(
                        'inbox.deleteConfirmMessage',
                        'Are you sure you want to delete this inbox item? This action cannot be undone.'
                    )}
                    onConfirm={confirmDelete}
                    onCancel={() => setShowConfirmDialog(false)}
                />
            )}
        </div>
    );
};

export default InboxItemDetail;
