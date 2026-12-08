'use strict';

const request = require('supertest');
const path = require('path');
const fs = require('fs').promises;
const app = require('../../app');
const {
    InboxItem,
    InboxItemAttachment,
    Note,
    NoteAttachment,
} = require('../../models');
const { getConfig } = require('../../config/config');
const { createTestUser } = require('../helpers/testUtils');

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

describe('Inbox conversion partial attachment failure and recovery', () => {
    const testFilesDir = path.join(__dirname, '../test-files-inbox-recovery');
    const uploadPath = getConfig().uploadPath;
    let owner;
    let agent;
    let otherAgent;
    let item;
    let note;
    let firstUpload;
    let secondUpload;
    let blockerPath;

    const login = async (email) => {
        const loggedIn = request.agent(app);
        const response = await loggedIn
            .post('/api/login')
            .send({ email, password: 'password123' });
        expect(response.status).toBe(200);
        return loggedIn;
    };

    beforeAll(async () => {
        await fs.mkdir(testFilesDir, { recursive: true });
        await fs.writeFile(
            path.join(testFilesDir, 'first.txt'),
            'first attachment bytes'
        );
        await fs.writeFile(
            path.join(testFilesDir, 'second.pdf'),
            'PDF attachment bytes'
        );
    });

    afterAll(async () => {
        await fs.rm(testFilesDir, { recursive: true, force: true });
        if (blockerPath) {
            await fs
                .rm(blockerPath, { recursive: true, force: true })
                .catch(() => {});
        }
    });

    beforeEach(async () => {
        owner = await createTestUser({
            email: `inbox-recovery-owner_${Date.now()}_${Math.random()}@test.com`,
        });
        const reader = await createTestUser({
            email: `inbox-recovery-reader_${Date.now()}_${Math.random()}@test.com`,
        });
        agent = await login(owner.email);
        otherAgent = await login(reader.email);

        item = await InboxItem.create({
            content: 'Recover customer material #review #待确认井号词',
            title: 'Recover customer material #review #待确认井号词',
            source: 'web',
            user_id: owner.id,
        });
        note = await Note.create({
            title: 'Recovered customer note',
            content: 'Base note body',
            user_id: owner.id,
        });

        const first = await agent
            .post(`/api/inbox/${item.uid}/attachments`)
            .attach('file', path.join(testFilesDir, 'first.txt'));
        expect(first.status).toBe(201);
        firstUpload = first.body;

        const second = await agent
            .post(`/api/inbox/${item.uid}/attachments`)
            .attach('file', path.join(testFilesDir, 'second.pdf'));
        expect(second.status).toBe(201);
        secondUpload = second.body;

        // Make the second move fail with EISDIR: its destination path is an
        // existing directory. The first file is moved before this row.
        const noteFilesDir = path.join(uploadPath, 'note-files');
        await fs.mkdir(noteFilesDir, { recursive: true });
        blockerPath = path.join(noteFilesDir, secondUpload.stored_filename);
        await fs.mkdir(blockerPath, { recursive: true });
    });

    it('keeps the inbox item active after one failed move, then retries idempotently and reconciles links, permissions and count', async () => {
        const firstProcess = await agent
            .patch(`/api/inbox/${item.uid}/process`)
            .send({ note_uid: note.uid });

        expect(firstProcess.status).toBe(200);
        expect(firstProcess.body.status).toBe('added');
        expect(firstProcess.body.conversion_status).toBe('partial');
        expect(firstProcess.body.conversion.attempts).toBe(1);
        expect(firstProcess.body.target_type).toBe('note');
        expect(firstProcess.body.target_uid).toBe(note.uid);
        expect(firstProcess.body.conversion.move.moved).toHaveLength(1);
        expect(firstProcess.body.conversion.move.failed).toHaveLength(1);
        expect(firstProcess.body.conversion.move.failed[0].uid).toBe(
            secondUpload.uid
        );
        expect(firstProcess.body.attachments).toHaveLength(1);
        expect(firstProcess.body.attachments[0].uid).toBe(secondUpload.uid);

        const remainingInboxRows = await InboxItemAttachment.findAll({
            where: { inbox_item_id: item.id },
        });
        expect(remainingInboxRows.map((row) => row.uid)).toEqual([
            secondUpload.uid,
        ]);

        let noteAttachments = await NoteAttachment.findAll({
            where: { note_id: note.id },
            order: [['created_at', 'ASC']],
        });
        expect(noteAttachments).toHaveLength(1);
        const movedFirst = firstProcess.body.conversion.move.moved[0];
        expect(noteAttachments[0].uid).toBe(movedFirst.uid);
        expect(noteAttachments[0].original_filename).toBe('first.txt');

        await note.reload();
        const firstLink = `/api/note/${note.uid}/attachments/${movedFirst.uid}/download`;
        expect(note.content).toContain('[first.txt](' + firstLink + ')');
        expect(note.content).not.toContain('second.pdf');
        expect(
            note.content.match(new RegExp(escapeRegExp(firstLink), 'g'))
        ).toHaveLength(1);

        // The moved first file is now authorized through the note; the failed
        // second file is still readable through the owner-only inbox route.
        const movedFirstUrl = await agent.get(movedFirst.file_url);
        expect(movedFirstUrl.status).toBe(200);
        const remainingInboxDownload = await agent.get(
            `/api/inbox/${item.uid}/attachments/${secondUpload.uid}/download`
        );
        expect(remainingInboxDownload.status).toBe(200);
        const remainingInboxFile = await agent.get(secondUpload.file_url);
        expect(remainingInboxFile.status).toBe(200);

        const strangerNoteFile = await otherAgent.get(movedFirst.file_url);
        expect(strangerNoteFile.status).toBe(403);

        // Recover the filesystem fault and retry the same target.
        await fs.rm(blockerPath, { recursive: true, force: true });
        blockerPath = null;

        const retryProcess = await agent
            .patch(`/api/inbox/${item.uid}/process`)
            .send({ note_uid: note.uid });

        expect(retryProcess.status).toBe(200);
        expect(retryProcess.body.status).toBe('processed');
        expect(retryProcess.body.conversion_status).toBe('completed');
        expect(retryProcess.body.conversion.attempts).toBe(2);
        expect(retryProcess.body.conversion.move.moved).toHaveLength(1);
        expect(retryProcess.body.conversion.move.failed).toEqual([]);

        expect(
            await InboxItemAttachment.count({
                where: { inbox_item_id: item.id },
            })
        ).toBe(0);

        noteAttachments = await NoteAttachment.findAll({
            where: { note_id: note.id },
            order: [['created_at', 'ASC']],
        });
        expect(noteAttachments).toHaveLength(2);

        await note.reload();
        const links = noteAttachments.map(
            (attachment) =>
                `/api/note/${note.uid}/attachments/${attachment.uid}/download`
        );
        expect(note.content).toContain('[first.txt](' + links[0] + ')');
        expect(note.content).toContain('[second.pdf](' + links[1] + ')');
        for (const link of links) {
            expect(
                note.content.match(new RegExp(escapeRegExp(link), 'g'))
            ).toHaveLength(1);
        }

        for (const attachment of noteAttachments) {
            const response = await agent.get(
                `/api/uploads/note-files/${attachment.stored_filename}`
            );
            expect(response.status).toBe(200);
            const stranger = await otherAgent.get(
                `/api/uploads/note-files/${attachment.stored_filename}`
            );
            expect(stranger.status).toBe(403);
        }

        const finalItem = await agent.get(`/api/inbox/${item.uid}`);
        expect(finalItem.status).toBe(200);
        expect(finalItem.body.status).toBe('processed');
        expect(finalItem.body.target_type).toBe('note');
        expect(finalItem.body.target_uid).toBe(note.uid);
        expect(finalItem.body.conversion_attempts).toBe(2);
        expect(Array.isArray(finalItem.body.conversion_history)).toBe(true);
        expect(finalItem.body.conversion_history).toHaveLength(2);

        const inboxList = await agent.get('/api/inbox');
        expect(inboxList.status).toBe(200);
        expect(
            (inboxList.body.items || inboxList.body).find(
                (entry) => entry.uid === item.uid
            )
        ).toBeUndefined();

        // The old inbox attachment route no longer owns the recovered file.
        const oldInboxDownload = await agent.get(
            `/api/inbox/${item.uid}/attachments/${secondUpload.uid}/download`
        );
        expect([404, 400]).toContain(oldInboxDownload.status);
        const oldInboxStatic = await agent.get(secondUpload.file_url);
        expect(oldInboxStatic.status).toBe(403);

        const strangerNote = await otherAgent.get(`/api/note/${note.uid}`);
        expect([403, 404]).toContain(strangerNote.status);
    });
});
