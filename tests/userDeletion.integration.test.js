import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { createHash } from 'node:crypto';

let app, mongo;
let owner, partner, target, assigned, outside, ownerSession, targetSession, targetCookie, branch;
const password = 'LocalFixture!123';
const newPassword = 'LocalFixture!456';
const oldReset = 'a'.repeat(48);
const oid = () => new mongoose.Types.ObjectId();
const model = (name) => mongoose.model(name);
const auth = (token) => ({ Authorization: `Bearer ${token}` });
const remove = (id, token = ownerSession) => request(app).delete(`/api/users/${id}`).set(token ? auth(token) : {});
const plan = (response, choose) => ({ confirmTasks: response.body.preview.confirmTasks, selections: response.body.preview.affected.map((task) => ({ id: task.id, ...choose(task) })) });
const discard = () => ({ action: 'delete' });
const create = (name, email, token, extra = {}) => request(app).post('/api/users').set(auth(token)).send({ name, email, password, ...extra }).expect(201);

beforeAll(async () => {
  process.env.JWT_SECRET = 'local-fixture-secret';
  process.env.LOGIN_RATE_LIMIT_MAX = '50';
  mongo = await MongoMemoryReplSet.create({ binary: { version: '8.2.6' }, replSet: { count: 1 } });
  process.env.MONGO_URI = mongo.getUri();
  await mongoose.connect(process.env.MONGO_URI);
  ({ default: app } = await import('../src/app.js'));
  const first = await request(app).post('/api/users/register').send({ name: 'Fixture Owner', email: 'owner@example.test', password }).expect(201);
  owner = first.body.id;
  ownerSession = first.body.token;
  partner = (await create('Fixture Co-manager', 'partner@example.test', ownerSession, { role: 'Admin' })).body.id;
  branch = (await request(app).post('/api/branches').set(auth(ownerSession)).send({ name: 'Fixture Branch' }).expect(201)).body._id;
  target = (await create('Fixture Staff', 'staff@example.test', ownerSession, { accessibleBranches: [branch], aiEnabled: true })).body.id;
  assigned = (await create('Fixture With Tasks', 'assigned@example.test', ownerSession, { role: 'Admin' })).body.id;
  const externalOwner = oid();
  outside = (await model('User').create({ name: 'Fixture Outside', email: 'outside@example.test', password, role: 'Manager', adminId: externalOwner })).id;
  const login = await request(app).post('/api/users/login').send({ identifier: 'staff@example.test', password }).expect(200);
  targetSession = login.body.token;
  targetCookie = login.headers['set-cookie'];
  await model('PasswordResetToken').create({ user: target, tokenHash: createHash('sha256').update(oldReset).digest('hex'), expiresAt: new Date(Date.now() + 120000) });
  await model('Task').create([
    { adminId: owner, createdBy: target, title: 'Personal fixture task' },
    { adminId: owner, createdBy: owner, assignedTo: assigned, title: 'Shared fixture task' },
    { adminId: owner, createdBy: assigned, assignedTo: partner, title: 'Task of teammate', status: 'Done' },
  ]);
  await model('LoginLockout').create({ email: 'id:staff@example.test' });
  await model('StepUpFail').create({ userId: target });
  await model('PushSubscription').create({ adminId: owner, userId: target, endpoint: 'https://example.test/push', keys: { auth: 'fixture', p256dh: 'fixture' } });
  await model('PushHold').create([{ key: 'target-only', userIds: [target], payload: {} }, { key: 'shared', userIds: [owner, target], payload: {} }]);
  await model('PushDispatch').create([{ kind: 'account', key: `daily-summary:u${target}:2026-12-22` }, { kind: 'account', key: `daily-summary:u${owner}:2026-12-22` }]);
  await model('AiProposal').create({ adminId: owner, userId: target, action: { type: 'demo' }, expiresAt: new Date(Date.now() + 120000) });
}, 180000);

afterAll(async () => { await mongoose.disconnect(); await mongo?.stop(); });

describe('managed account deletion', () => {
  it('enforces authorization, tenant boundaries and owner/self protection; lists no secrets', async () => {
    await remove(target, '').expect(401);
    await remove(target, targetSession).expect(403);
    await remove(outside).expect(404);
    await remove('not-an-id').expect(404);
    await remove(owner).expect(400);
    const partnerLogin = await request(app).post('/api/users/login').send({ identifier: 'partner@example.test', password }).expect(200);
    await remove(owner, partnerLogin.body.token).expect(400);
    await remove(partner, partnerLogin.body.token).expect(400);
    const list = await request(app).get('/api/users').set(auth(ownerSession)).expect(200);
    const staff = list.body.find((u) => u._id === target);
    expect(Object.keys(staff).sort()).toEqual(['_id', 'accessibleBranches', 'adminId', 'aiEnabled', 'createdAt', 'email', 'name', 'role']);
    expect(staff.accessibleBranches[0]._id).toBe(branch);
    await request(app).get('/api/users').set(auth(targetSession)).expect(403);
  });

  it('leaves shared assignments and their users untouched until the second approval', async () => {
    const check = await remove(assigned).expect(409);
    expect(check.body.preview.affected.map((t) => t.kind).sort()).toEqual(['incoming', 'outgoing']);
    await remove(assigned).send(plan(check, () => ({ action: 'transfer', recipientId: outside }))).expect(409);
    expect(await model('User').exists({ _id: assigned })).toBeTruthy();
    expect(await model('Task').exists({ assignedTo: assigned })).toBeTruthy();
  });

  it('rolls the deletion back if cleanup fails', async () => {
    const check = await remove(target).expect(409);
    const push = model('PushDispatch');
    const original = push.deleteMany;
    push.deleteMany = () => { throw new Error('Fixture cleanup failure'); };
    try { await remove(target).send(plan(check, discard)).expect(500); }
    finally { push.deleteMany = original; }
    expect(await model('User').exists({ _id: target })).toBeTruthy();
    expect(await model('Task').exists({ createdBy: target })).toBeTruthy();
    expect(await model('RefreshToken').exists({ user: target })).toBeTruthy();
  });

  it('purges account records and allows a fresh registration with the same email and name', async () => {
    const check = await remove(target).expect(409);
    await remove(target).send(plan(check, discard)).expect(200, { deleted: true });
    await remove(target).expect(404);
    for (const [name, filter] of [
      ['User', { _id: target }], ['Task', { createdBy: target }], ['RefreshToken', { user: target }],
      ['PasswordResetToken', { user: target }], ['StepUpFail', { userId: target }],
      ['LoginLockout', { email: 'id:staff@example.test' }], ['PushSubscription', { userId: target }],
      ['PushHold', { userIds: target }], ['PushHold', { key: 'target-only' }], ['PushDispatch', { key: `daily-summary:u${target}:2026-12-22` }],
      ['AiProposal', { userId: target }],
    ]) expect(await model(name).exists(filter), name).toBeNull();
    expect(await model('PushHold').exists({ key: 'shared', userIds: owner })).toBeTruthy();
    expect(await model('Branch').exists({ _id: branch })).toBeTruthy();
    expect(await model('Task').exists({ assignedTo: assigned })).toBeTruthy();
    const recreated = await request(app).post('/api/users').set(auth(ownerSession)).send({ name: 'Fixture Staff', email: 'staff@example.test', password: newPassword }).expect(201);
    expect(recreated.body.id).not.toBe(target);
    await request(app).get('/api/users/me').set(auth(targetSession)).expect(401);
    await request(app).post('/api/auth/refresh').set('Cookie', targetCookie).expect(401);
    await request(app).post('/api/users/password/reset').send({ token: oldReset, password }).expect(400);
    await request(app).post('/api/users/login').send({ identifier: 'staff@example.test', password }).expect(401);
    const fresh = await request(app).post('/api/users/login').send({ identifier: 'staff@example.test', password: newPassword }).expect(200);
    const me = await request(app).get('/api/users/me').set(auth(fresh.body.token)).expect(200);
    expect(me.body.aiEnabled).toBe(false);
    expect(me.body.accessibleBranches).toEqual([]);
    await request(app).get('/api/tasks').set(auth(fresh.body.token)).expect(200, []);
  });

  it('rechecks changed assignments before preserving them and deleting the account', async () => {
    const discarded = await model('Task').create({ adminId: owner, createdBy: owner, assignedTo: assigned, title: 'Shared task to discard' });
    await model('PushHold').create({ key: `task-done:${discarded._id}`, userIds: [owner], payload: { body: 'demo' } });
    const first = await remove(assigned).expect(409);
    await model('Task').create({ adminId: owner, createdBy: owner, assignedTo: assigned, title: 'New shared fixture task' });
    const choose = (task) => ({ action: task.kind === 'incoming' ? 'return' : 'keep' });
    const refreshed = await remove(assigned).send(plan(first, choose)).expect(409);
    expect(refreshed.body.preview.affected.map((t) => t.kind).sort()).toEqual(['incoming', 'incoming', 'incoming', 'outgoing']);
    expect(await model('User').exists({ _id: assigned })).toBeTruthy();
    await remove(assigned).send(plan(refreshed, (task) => task.title === 'New shared fixture task' ? { action: 'transfer', recipientId: partner } : task.title === 'Shared task to discard' ? discard() : choose(task))).expect(200);
    expect(String((await model('Task').findOne({ title: 'New shared fixture task' })).assignedTo)).toBe(partner);
    expect(await model('Task').exists({ _id: discarded._id })).toBeNull();
    expect(await model('PushHold').exists({ key: `task-done:${discarded._id}` })).toBeNull();
    const returned = await model('Task').findOne({ title: 'Shared fixture task' });
    expect(returned.assignedTo).toBeNull();
    expect(String(returned.createdBy)).toBe(owner);
    expect(returned.ownershipAdjusted).toBe('returned');
    const transferred = await model('Task').findOne({ title: 'Task of teammate' });
    expect(transferred.status).toBe('Done');
    expect(String(transferred.assignedTo)).toBe(partner);
    expect(String(transferred.createdBy)).toBe(owner);
    expect(transferred.ownershipAdjusted).toBe('transferred');
  });


  it('will not delete without reviewing a new assignment committed during deletion', async () => {
    const racer = (await create('Concurrent fixture', 'concurrent@example.test', ownerSession)).body.id;
    const users = model('User');
    const removeUser = users.deleteOne;
    let entered, resume;
    const hit = new Promise((resolve) => { entered = resolve; });
    const proceed = new Promise((resolve) => { resume = resolve; });
    let first = true;
    users.deleteOne = async (...args) => {
      if (first && String(args[0]._id) === racer) { first = false; entered(); await proceed; }
      return removeUser.apply(users, args);
    };
    const deletion = remove(racer).then((response) => response);
    try {
      await Promise.race([hit, deletion.then(() => { throw new Error('Deletion did not reach write checkpoint'); })]);
      await request(app).post('/api/tasks').set(auth(ownerSession)).send({ title: 'Concurrent assignment', assignees: [racer] }).expect(201);
    } finally {
      users.deleteOne = removeUser;
      resume();
    }
    const checked = await deletion;
    expect(checked.status).toBe(409);
    expect(checked.body.preview.affected[0].title).toBe('Concurrent assignment');
    expect(await users.exists({ _id: racer })).toBeTruthy();
  });

});
