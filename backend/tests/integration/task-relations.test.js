const request = require('supertest');
const app = require('../../app');
const { Task, TaskRelation, TaskEvent, Permission } = require('../../models');
const { createTestUser } = require('../helpers/testUtils');

describe('Task relations', () => {
    let user, outsider, agent, outsiderAgent;

    const login = async (email) => {
        const a = request.agent(app);
        await a.post('/api/login').send({ email, password: 'password123' });
        return a;
    };

    const makeTask = async (name, a = agent) => {
        const res = await a.post('/api/task').send({ name });
        return res.body;
    };

    const link = (from, to, type, a = agent) =>
        a
            .post(`/api/task/${from.uid}/relations`)
            .send({ target_uid: to.uid, type });

    beforeEach(async () => {
        user = await createTestUser({
            email: `rel_${Date.now()}@test.com`,
            timezone: 'UTC',
        });
        outsider = await createTestUser({
            email: `rel_out_${Date.now()}@test.com`,
            timezone: 'UTC',
        });
        agent = await login(user.email);
        outsiderAgent = await login(outsider.email);
    });

    it('stores one row and shows the inverse from the other side', async () => {
        const a = await makeTask('A');
        const b = await makeTask('B');

        const res = await link(a, b, 'blocks');
        expect(res.status).toBe(201);
        expect(res.body.type).toBe('blocks');

        expect(await TaskRelation.count()).toBe(1);

        const fromA = await agent.get(`/api/task/${a.uid}/relations`);
        expect(fromA.body.relations).toHaveLength(1);
        expect(fromA.body.relations[0]).toMatchObject({
            type: 'blocks',
            task: { uid: b.uid, name: 'B' },
        });

        const fromB = await agent.get(`/api/task/${b.uid}/relations`);
        expect(fromB.body.relations[0]).toMatchObject({
            type: 'blocked_by',
            task: { uid: a.uid },
        });
    });

    it('accepts blocked_by and duplicated_by as the reverse direction', async () => {
        const a = await makeTask('A');
        const b = await makeTask('B');

        await link(a, b, 'blocked_by');
        const fromB = await agent.get(`/api/task/${b.uid}/relations`);
        expect(fromB.body.relations[0].type).toBe('blocks');

        const c = await makeTask('C');
        await link(a, c, 'duplicated_by');
        const fromC = await agent.get(`/api/task/${c.uid}/relations`);
        expect(fromC.body.relations[0].type).toBe('duplicates');
    });

    it('treats related_to as symmetric and refuses a second copy', async () => {
        const a = await makeTask('A');
        const b = await makeTask('B');

        expect((await link(a, b, 'related_to')).status).toBe(201);
        expect((await link(b, a, 'related_to')).status).toBe(409);
        expect(await TaskRelation.count()).toBe(1);
    });

    it('refuses self links, duplicates of an existing link, and bad types', async () => {
        const a = await makeTask('A');
        const b = await makeTask('B');

        expect((await link(a, a, 'blocks')).status).toBe(400);
        expect((await link(a, b, 'nonsense')).status).toBe(400);
        expect((await link(a, b, 'blocks')).status).toBe(201);
        expect((await link(a, b, 'blocks')).status).toBe(409);
    });

    it('refuses circular blocking chains', async () => {
        const a = await makeTask('A');
        const b = await makeTask('B');
        const c = await makeTask('C');

        await link(a, b, 'blocks');
        await link(b, c, 'blocks');

        const res = await link(c, a, 'blocks');
        expect(res.status).toBe(409);
        expect((await link(b, a, 'blocks')).status).toBe(409);
    });

    it('does not reveal or link tasks the caller cannot access', async () => {
        const mine = await makeTask('Mine');
        const theirs = await makeTask('Theirs', outsiderAgent);

        const res = await link(mine, theirs, 'blocks');
        expect(res.status).toBe(404);

        const read = await outsiderAgent.get(`/api/task/${mine.uid}/relations`);
        expect([403, 404]).toContain(read.status);
    });

    it('flags a task as blocked until the blocker is resolved', async () => {
        const a = await makeTask('Blocker');
        const b = await makeTask('Blocked');
        await link(a, b, 'blocks');

        let fetched = (await agent.get(`/api/task/${b.uid}`)).body;
        expect(fetched.is_blocked).toBe(true);
        expect(fetched.blocked_by_count).toBe(1);

        await agent.patch(`/api/task/${a.uid}`).send({ status: 'done' });

        fetched = (await agent.get(`/api/task/${b.uid}`)).body;
        expect(fetched.is_blocked).toBe(false);
    });

    it('flags blocked tasks on the project page so the badge survives a reload', async () => {
        const project = (
            await agent.post('/api/project').send({ name: 'Relations' })
        ).body;
        const inProject = async (name) =>
            (
                await agent
                    .post('/api/task')
                    .send({ name, project_id: project.id })
            ).body;
        const a = await inProject('Blocker');
        const b = await inProject('Blocked');
        await link(a, b, 'blocks');

        const res = await agent.get(`/api/project/${project.uid}`);
        expect(res.status).toBe(200);
        const byName = Object.fromEntries(
            res.body.Tasks.map((t) => [t.name, t])
        );
        expect(byName.Blocked).toMatchObject({
            is_blocked: true,
            blocked_by_count: 1,
        });
        expect(byName.Blocker).toMatchObject({
            is_blocked: false,
            blocked_by_count: 0,
        });
    });

    it('does not stop a blocked task from being completed', async () => {
        const a = await makeTask('Blocker');
        const b = await makeTask('Blocked');
        await link(a, b, 'blocks');

        const res = await agent
            .patch(`/api/task/${b.uid}`)
            .send({ status: 'done' });
        expect(res.status).toBe(200);
        expect(res.body.status).toBe(2);
    });

    it('filters lists by blocked state only when asked', async () => {
        const a = await makeTask('Blocker');
        const b = await makeTask('Blocked');
        const c = await makeTask('Free');
        await link(a, b, 'blocks');

        const names = (res) => res.body.tasks.map((t) => t.name).sort();

        const all = await agent.get('/api/tasks?type=all');
        expect(names(all)).toEqual(['Blocked', 'Blocker', 'Free']);

        const blocked = await agent.get('/api/tasks?type=all&blocked=true');
        expect(names(blocked)).toEqual(['Blocked']);

        const unblocked = await agent.get('/api/tasks?type=all&blocked=false');
        expect(names(unblocked)).toEqual(['Blocker', 'Free']);
        expect(c.uid).toBeDefined();
    });

    it('removes a relation from either side and logs events', async () => {
        const a = await makeTask('A');
        const b = await makeTask('B');
        const created = await link(a, b, 'blocks');

        const res = await agent.delete(
            `/api/task/${b.uid}/relations/${created.body.uid}`
        );
        expect(res.status).toBe(204);
        expect(await TaskRelation.count()).toBe(0);

        const types = (await TaskEvent.findAll()).map((e) => e.event_type);
        expect(types).toContain('relation_added');
        expect(types).toContain('relation_removed');
    });

    it('removes relations when a task is deleted', async () => {
        const a = await makeTask('A');
        const b = await makeTask('B');
        await link(a, b, 'blocks');

        const res = await agent.delete(`/api/task/${a.uid}`);
        expect(res.status).toBe(200);
        expect(await TaskRelation.count()).toBe(0);
    });

    it('previews and rejects closure of a chain longer than 100 levels without truncation', async () => {
        const edgeCount = 105;
        const chain = await Task.bulkCreate(
            Array.from({ length: edgeCount + 1 }, (_, index) => ({
                name: `Long chain ${index + 1}`,
                user_id: user.id,
                status: Task.STATUS.NOT_STARTED,
            }))
        );
        await TaskRelation.bulkCreate(
            chain.slice(0, -1).map((task, index) => ({
                uid: `long-chain-relation-${Date.now()}-${index}`,
                source_task_id: task.id,
                target_task_id: chain[index + 1].id,
                relation_type: 'blocks',
                created_by_user_id: user.id,
            }))
        );

        const first = chain[0];
        const last = chain[chain.length - 1];

        const preview = await agent
            .post(`/api/task/${last.uid}/relations/preview`)
            .send({ target_uid: first.uid, type: 'blocks' });
        expect(preview.status).toBe(200);
        expect(preview.body.would_create_cycle).toBe(true);
        expect(preview.body.cycle.truncated).toBe(false);
        expect(preview.body.cycle.cycle_edge_count).toBe(edgeCount + 1);
        // The ordered path repeats the closing endpoint so clients can draw
        // the final edge back to the first task.
        expect(preview.body.cycle.path).toHaveLength(edgeCount + 2);

        const closure = await link(last, first, 'blocks');
        expect(closure.status).toBe(409);
        expect(closure.body.error).toMatch(/circular blocking chain/i);
        expect(closure.body.cycle_edge_count).toBe(edgeCount + 1);
        expect(await TaskRelation.count({ where: { relation_type: 'blocks' } })).toBe(
            edgeCount
        );

        const graph = await agent.get(`/api/task/${first.uid}/dependency-graph`);
        expect(graph.status).toBe(200);
        expect(graph.body.summary.truncated).toBe(false);
        expect(graph.body.summary.node_count).toBe(edgeCount + 1);
        expect(graph.body.summary.edge_count).toBe(edgeCount);
        expect(graph.body.cycle.detected).toBe(false);
        expect(graph.body.nodes).toHaveLength(edgeCount + 1);
        expect(graph.body.edges).toHaveLength(edgeCount);

        // The rejected closure leaves the existing chain legal; adding a
        // new forward dependency is the corrected relation.
        const side = await makeTask('Legal side task');
        const legal = await link(last, side, 'blocks');
        expect(legal.status).toBe(201);

        const correctedGraph = await agent.get(
            `/api/task/${first.uid}/dependency-graph`
        );
        expect(correctedGraph.status).toBe(200);
        expect(correctedGraph.body.cycle.detected).toBe(false);
        expect(correctedGraph.body.summary.node_count).toBe(edgeCount + 2);
        expect(correctedGraph.body.summary.edge_count).toBe(edgeCount + 1);
    });

    it('keeps project timeline links and blocked state consistent after removal', async () => {
        const project = (
            await agent.post('/api/project').send({ name: 'Timeline consistency' })
        ).body;
        const a = (
            await agent
                .post('/api/task')
                .send({ name: 'Timeline blocker', project_id: project.id })
        ).body;
        const b = (
            await agent
                .post('/api/task')
                .send({ name: 'Timeline blocked', project_id: project.id })
        ).body;

        const created = await link(a, b, 'blocks');
        expect(created.status).toBe(201);

        let projectResponse = await agent.get(`/api/project/${project.uid}`);
        expect(projectResponse.status).toBe(200);
        expect(projectResponse.body.task_links).toEqual([
            { from_uid: a.uid, to_uid: b.uid },
        ]);

        const relations = (
            await agent.get(`/api/task/${b.uid}/relations`)
        ).body.relations;
        const relationUid = relations.find((r) => r.task.uid === a.uid).uid;
        const removed = await agent.delete(
            `/api/task/${b.uid}/relations/${relationUid}`
        );
        expect(removed.status).toBe(204);

        projectResponse = await agent.get(`/api/project/${project.uid}`);
        expect(projectResponse.body.task_links).toEqual([]);
        const blockedTask = (await agent.get(`/api/task/${b.uid}`)).body;
        expect(blockedTask.is_blocked).toBe(false);
        expect(blockedTask.blocked_by_count).toBe(0);
        expect(await TaskRelation.count()).toBe(0);
    });

    it('can remove a direct relation with its stable UID after the other endpoint permission is revoked', async () => {
        const original = await makeTask('Original dependency endpoint');
        const otherTask = await Task.create({
            name: 'Revoked dependency endpoint',
            user_id: outsider.id,
            status: Task.STATUS.NOT_STARTED,
        });
        await Permission.create({
            user_id: user.id,
            resource_type: 'task',
            resource_uid: otherTask.uid,
            access_level: 'rw',
            propagation: 'direct',
            granted_by_user_id: outsider.id,
            status: 'accepted',
        });
        await Permission.create({
            user_id: outsider.id,
            resource_type: 'task',
            resource_uid: original.uid,
            access_level: 'rw',
            propagation: 'direct',
            granted_by_user_id: user.id,
            status: 'accepted',
        });

        const created = await link(original, otherTask, 'blocks');
        expect(created.status).toBe(201);
        const relationUid = created.body.uid;

        let list = await agent.get(`/api/task/${original.uid}/relations`);
        expect(list.body.relations).toHaveLength(1);
        expect(list.body.hidden_relations).toEqual([]);

        // The other owner revokes the main user's access to that endpoint.
        await Permission.destroy({
            where: {
                user_id: user.id,
                resource_type: 'task',
                resource_uid: otherTask.uid,
            },
        });

        list = await agent.get(`/api/task/${original.uid}/relations`);
        expect(list.body.relations).toEqual([]);
        expect(list.body.hidden_relations).toHaveLength(1);
        expect(list.body.hidden_relations[0]).toMatchObject({
            uid: relationUid,
            type: 'blocks',
            hidden: true,
        });

        const graph = await agent.get(`/api/task/${original.uid}/dependency-graph`);
        expect(graph.status).toBe(200);
        expect(graph.body.hidden_relations).toHaveLength(1);
        expect(graph.body.hidden_relations[0].uid).toBe(relationUid);

        // The old relation identifier still addresses the incident row on
        // the task the caller can edit.
        const removed = await agent.delete(
            `/api/task/${original.uid}/relations/${relationUid}`
        );
        expect(removed.status).toBe(204);
        expect(await TaskRelation.count()).toBe(0);

        // A retried delete reports the already-terminal state; the frontend
        // treats this 404 as idempotent success and refreshes both views.
        const retry = await agent.delete(
            `/api/task/${original.uid}/relations/${relationUid}`
        );
        expect(retry.status).toBe(404);
        expect(await TaskRelation.count()).toBe(0);

        // Restore access and retry the relationship workflow with a fresh
        // legal link; no stale one-sided row is resurrected.
        await Permission.create({
            user_id: user.id,
            resource_type: 'task',
            resource_uid: otherTask.uid,
            access_level: 'rw',
            propagation: 'direct',
            granted_by_user_id: outsider.id,
            status: 'accepted',
        });
        const restoredList = await agent.get(
            `/api/task/${original.uid}/relations`
        );
        expect(restoredList.body.relations).toEqual([]);
        expect(restoredList.body.hidden_relations).toEqual([]);

        const recreated = await link(original, otherTask, 'blocks');
        expect(recreated.status).toBe(201);
        const bothSides = await agent.get(`/api/task/${original.uid}/relations`);
        expect(bothSides.body.relations[0].task.uid).toBe(otherTask.uid);
        const outsiderRelations = await outsiderAgent.get(
            `/api/task/${otherTask.uid}/relations`
        );
        expect(outsiderRelations.status).toBe(200);
        expect(outsiderRelations.body.relations[0]).toMatchObject({
            type: 'blocked_by',
            task: { uid: original.uid },
        });
    });
});
