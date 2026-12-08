import { test, expect } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';

test.describe.serial('Inbox conversion preview and partial recovery', () => {
    test('keeps unrecognized hash text, confirms an editable Note preview, recovers a failed attachment, and reopens the note', async ({
        page,
        baseURL,
    }) => {
        test.setTimeout(120_000);

        const appUrl =
            baseURL ?? process.env.APP_URL ?? 'http://localhost:8080';
        const email = process.env.E2E_EMAIL || 'test@tududi.com';
        const password = process.env.E2E_PASSWORD || 'password123';
        const api = page.context().request;
        const suffix = `${Date.now()}-${test.info().workerIndex}`;
        const unknownHash = `#待确认井号词${suffix}`;
        const content = `客户复盘验收 ${suffix} 明天 #review ${unknownHash}`;
        const projectName = `Conversion Preview ${suffix}`;
        const tagName = `验收${suffix}`;
        const uploadRoot = path.resolve(__dirname, '../../backend/uploads');
        let blockerPath = '';
        let noteUid = '';
        let itemUid = '';
        let projectUid = '';
        let csrfHeaders: Record<string, string> = {};

        try {
            // Login through the real UI so the browser session and API context share cookies.
            await page.goto(`${appUrl}/login`);
            await page.getByTestId('login-email').fill(email);
            await page.getByTestId('login-password').fill(password);
            await page.getByTestId('login-submit').click();
            await page.waitForURL(/\/(dashboard|today)/, { timeout: 15_000 });

            const csrfResponse = await api.get(`${appUrl}/api/csrf-token`);
            expect(csrfResponse.ok()).toBeTruthy();
            const { csrfToken } = await csrfResponse.json();
            csrfHeaders = { 'x-csrf-token': csrfToken };

            const projectResponse = await api.post(`${appUrl}/api/project`, {
                headers: csrfHeaders,
                data: { name: projectName },
            });
            expect(projectResponse.status()).toBe(201);
            const project = await projectResponse.json();
            projectUid = project.uid;

            const itemResponse = await api.post(`${appUrl}/api/inbox`, {
                headers: csrfHeaders,
                data: { content },
            });
            expect(itemResponse.status()).toBe(201);
            const item = await itemResponse.json();
            itemUid = item.uid;

            const firstUpload = await api.post(
                `${appUrl}/api/inbox/${item.uid}/attachments`,
                {
                    headers: csrfHeaders,
                    multipart: {
                        file: {
                            name: 'first.txt',
                            mimeType: 'text/plain',
                            buffer: Buffer.from('first attachment bytes'),
                        },
                    },
                }
            );
            expect(firstUpload.status()).toBe(201);

            const secondUpload = await api.post(
                `${appUrl}/api/inbox/${item.uid}/attachments`,
                {
                    headers: csrfHeaders,
                    multipart: {
                        file: {
                            name: 'second.pdf',
                            mimeType: 'application/pdf',
                            buffer: Buffer.from('%PDF-1.4 second attachment'),
                        },
                    },
                }
            );
            expect(secondUpload.status()).toBe(201);

            const itemDetailResponse = await api.get(
                `${appUrl}/api/inbox/${item.uid}`
            );
            const itemDetail = await itemDetailResponse.json();
            const firstAttachment = itemDetail.attachments.find(
                (file: any) => file.original_filename === 'first.txt'
            );
            const secondAttachment = itemDetail.attachments.find(
                (file: any) => file.original_filename === 'second.pdf'
            );
            expect(firstAttachment).toBeTruthy();
            expect(secondAttachment).toBeTruthy();

            // Inject the same second-file move fault used by the backend
            // integration test: the destination path is an existing directory.
            blockerPath = path.join(
                uploadRoot,
                'note-files',
                secondAttachment.stored_filename
            );
            await fs.mkdir(path.dirname(blockerPath), { recursive: true });
            await fs.mkdir(blockerPath, { recursive: true });

            // Open the real inbox item and choose Note to open the new preview.
            await page.goto(`${appUrl}/inbox`);
            await expect(page.getByText(suffix).first()).toBeVisible({
                timeout: 20_000,
            });
            await page.getByText(suffix).first().click();
            await expect(page.getByTestId('inbox-convert-note')).toBeVisible();
            await page.getByTestId('inbox-convert-note').click();

            await expect(
                page.getByTestId('inbox-conversion-preview')
            ).toBeVisible();
            const titleInput = page.getByTestId('conversion-title-input');
            await expect(titleInput).toHaveValue(
                new RegExp(unknownHash.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
                {
                    timeout: 15_000,
                }
            );
            await expect(
                page.getByTestId(`unknown-hash-待确认井号词${suffix}`)
            ).toBeVisible();
            await expect(titleInput).not.toHaveValue(/#review/);

            // Modify the conversion selection and metadata before publishing.
            await page.getByTestId('conversion-kind-task').click();
            await expect(
                page.getByTestId('conversion-due-date-input')
            ).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);
            await page.getByTestId('conversion-kind-note').click();
            await expect(titleInput).toHaveValue(
                new RegExp(unknownHash.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
            );

            await page
                .getByTestId('conversion-project-select')
                .selectOption(project.uid);
            await page.getByTestId('conversion-tag-input').fill(tagName);
            await page.getByTestId('conversion-tag-input').press('Enter');
            await expect(
                page.getByTestId(`conversion-tag-${tagName}`)
            ).toBeVisible();

            const firstProcessResponsePromise = page.waitForResponse(
                (response) =>
                    response.url().includes(`/api/inbox/${item.uid}/process`) &&
                    response.request().method() === 'PATCH',
                { timeout: 30_000 }
            );
            await page.getByTestId('conversion-confirm').click();
            const firstProcessResponse = await firstProcessResponsePromise;
            expect(firstProcessResponse.status()).toBe(200);
            const firstProcess = await firstProcessResponse.json();
            noteUid = firstProcess.conversion.target_uid;

            expect(firstProcess.status).toBe('added');
            expect(firstProcess.conversion_status).toBe('partial');
            expect(firstProcess.conversion.attempts).toBe(1);
            expect(firstProcess.conversion.move.failed).toHaveLength(1);
            expect(firstProcess.conversion.move.failed[0].uid).toBe(
                secondAttachment.uid
            );
            await expect(
                page.getByTestId('conversion-partial-alert')
            ).toBeVisible();

            // Read the remaining file from the original inbox and the first
            // moved link from the target note.
            const partialInbox = await (
                await api.get(`${appUrl}/api/inbox/${item.uid}`)
            ).json();
            expect(partialInbox.status).toBe('added');
            expect(
                partialInbox.attachments.map((file: any) => file.uid)
            ).toEqual([secondAttachment.uid]);

            const partialNote = await (
                await api.get(`${appUrl}/api/note/${noteUid}`)
            ).json();
            const firstMovedUid = firstProcess.conversion.move.moved[0].uid;
            expect(partialNote.content).toContain(
                `[first.txt](/api/note/${noteUid}/attachments/${firstMovedUid}/download)`
            );
            expect(partialNote.content).not.toContain('second.pdf');

            // Repair the fault and retry against the same Note target.
            await fs.rm(blockerPath, { recursive: true, force: true });
            blockerPath = '';

            const retryProcessResponsePromise = page.waitForResponse(
                (response) =>
                    response.url().includes(`/api/inbox/${item.uid}/process`) &&
                    response.request().method() === 'PATCH',
                { timeout: 30_000 }
            );
            await page.getByTestId('conversion-confirm').click();
            const retryProcessResponse = await retryProcessResponsePromise;
            expect(retryProcessResponse.status()).toBe(200);
            const retryProcess = await retryProcessResponse.json();
            expect(retryProcess.status).toBe('processed');
            expect(retryProcess.conversion_status).toBe('completed');
            expect(retryProcess.conversion.attempts).toBe(2);
            expect(retryProcess.conversion.move.failed).toEqual([]);
            await expect(page.getByTestId('conversion-success')).toBeVisible();

            // Reopen the target note and reconcile body links, ownership and count.
            const finalInbox = await (
                await api.get(`${appUrl}/api/inbox/${item.uid}`)
            ).json();
            expect(finalInbox.status).toBe('processed');
            expect(finalInbox.target_type).toBe('note');
            expect(finalInbox.target_uid).toBe(noteUid);
            expect(finalInbox.conversion_attempts).toBe(2);
            expect(finalInbox.conversion_history).toHaveLength(2);

            const finalNote = await (
                await api.get(`${appUrl}/api/note/${noteUid}`)
            ).json();
            const noteAttachments = await (
                await api.get(`${appUrl}/api/note/${noteUid}/attachments`)
            ).json();
            expect(noteAttachments).toHaveLength(2);

            for (const [filename, attachment] of [
                ['first.txt', noteAttachments[0]],
                ['second.pdf', noteAttachments[1]],
            ] as const) {
                const link = `/api/note/${noteUid}/attachments/${attachment.uid}/download`;
                expect(finalNote.content).toContain(`[${filename}](${link})`);
                expect(
                    finalNote.content.match(
                        new RegExp(
                            link.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
                            'g'
                        )
                    )
                ).toHaveLength(1);
                const fileResponse = await api.get(
                    `${appUrl}/api/uploads/note-files/${attachment.stored_filename}`
                );
                expect(fileResponse.status()).toBe(200);
            }

            const oldInboxDownload = await api.get(
                `${appUrl}/api/inbox/${item.uid}/attachments/${secondAttachment.uid}/download`
            );
            expect([400, 404]).toContain(oldInboxDownload.status());

            await page.getByTestId('conversion-open-target').click();
            await page.waitForURL(new RegExp(`/notes/${noteUid}`), {
                timeout: 15_000,
            });
            await expect(page.locator('body')).toContainText('second.pdf', {
                timeout: 15_000,
            });
        } finally {
            if (blockerPath) {
                await fs
                    .rm(blockerPath, { recursive: true, force: true })
                    .catch(() => {});
            }
            if (noteUid) {
                await api
                    .delete(`${appUrl}/api/note/${noteUid}`, {
                        headers: csrfHeaders,
                    })
                    .catch(() => {});
            }
            await api
                .delete(`${appUrl}/api/inbox/${itemUid}`, {
                    headers: csrfHeaders,
                })
                .catch(() => {});
            await api
                .delete(`${appUrl}/api/project/${projectUid}`, {
                    headers: csrfHeaders,
                })
                .catch(() => {});
        }
    });
});
