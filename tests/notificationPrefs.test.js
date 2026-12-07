import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import path from 'path';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { israelToday } from '../src/utils/israelTime.js';
import { normalizePrefs, filterByPrefs, parsePrefsUpdate, allowsItem, prefKeyForItem } from '../frontend/notificationPrefs.js';

// Per-user choice of notifications: tasks / approvals (licenses) / rent.
describe('notificationPrefs (pure)', () => {
  it('defaults every kind to on, and only an explicit false turns one off', () => {
    expect(normalizePrefs(undefined)).toEqual({ tasks: true, approvals: true, rentCharge: false, rentEnd: true, rentOverdue: true });
    expect(normalizePrefs({ rentCharge: false, rentEnd: false })).toEqual({ tasks: true, approvals: true, rentCharge: false, rentEnd: false, rentOverdue: true });
  });
  it('maps each alert kind to its preference and never hides unknown kinds', () => {
    const off = { tasks: false, approvals: false, rentCharge: false, rentEnd: false, rentOverdue: false };
    expect(allowsItem(off, { kind: 'License' })).toBe(false);
    expect(allowsItem(off, { kind: 'Rent' })).toBe(false);
    for (const kind of ['Task', 'TaskReminder', 'TaskAssigned', 'TaskDone']) expect(allowsItem(off, { kind })).toBe(false);
    expect(allowsItem(off, { kind: 'Summary' })).toBe(true);
  });
  it('every combination of the choices filters exactly the chosen kinds', () => {
    const items = [{ kind: 'License' }, { kind: 'Rent' }, { kind: 'Task' }];
    for (let mask = 0; mask < 8; mask++) {
      const prefs = { approvals: !!(mask & 1), rentCharge: !!(mask & 2), rentEnd: !!(mask & 2), tasks: !!(mask & 4) };
      const kinds = filterByPrefs(prefs, items).map((i) => i.kind).sort();
      const expected = [prefs.approvals && 'License', prefs.rentCharge && 'Rent', prefs.tasks && 'Task'].filter(Boolean).sort();
      expect(kinds).toEqual(expected);
    }
  });
  it('rent has two separate choices: payment about to be charged vs agreement about to end', () => {
    const charge = { kind: 'Rent', rentTrigger: 'day_before_due' };
    const end = { kind: 'Rent', rentTrigger: 'week_before_series_end' };
    const onlyEnd = { tasks: true, approvals: true, rentCharge: false, rentEnd: true };
    expect(filterByPrefs(onlyEnd, [charge, end])).toEqual([end]);
    expect(filterByPrefs({ ...onlyEnd, rentCharge: true, rentEnd: false }, [charge, end])).toEqual([charge]);
    for (const t of ['month_before_series_end', 'week_before_series_end', 'series_end_day']) expect(allowsItem({ rentEnd: false }, { kind: 'Rent', rentTrigger: t })).toBe(false);
    expect(prefKeyForItem({ kind: 'Rent', rentTrigger: 'overdue_unpaid' })).toBe('rentOverdue');
    expect(allowsItem({ rentOverdue: false }, { kind: 'Rent', rentTrigger: 'overdue_unpaid' })).toBe(false);
    expect(allowsItem({ rentEnd: false, rentCharge: false }, { kind: 'Rent', rentTrigger: 'overdue_unpaid' })).toBe(true);
  });
  it('validates updates: booleans for known keys only', () => {
    expect(parsePrefsUpdate({ rentCharge: false, rentEnd: false }).ok).toBe(true);
    expect(parsePrefsUpdate({ rentCharge: 'no', rentEnd: 'no' }).ok).toBe(false);
    expect(parsePrefsUpdate({}).ok).toBe(false);
    expect(parsePrefsUpdate({ other: true }).ok).toBe(false);
  });
});

let mongoServer; let app; let adminToken; let adminId; let branch; let mgrToken; let mgrId;
let User; let RentPayment; let RentReminder; let Notification; let PushSubscription; let PushDispatch; let Task;
let generateDueRentReminders; let dispatchDuePushes; let pushTaskEvent;
const auth = (t) => ({ Authorization: `Bearer ${t}` });

beforeAll(async () => {
  process.env.NODE_ENV = 'test'; process.env.JWT_SECRET = 'test-secret'; process.env.REFRESH_TOKEN_TTL_MS = '2592000000';
  process.env.S3_BUCKET_NAME = 'test-bucket'; process.env.S3_REGION = 'us-east-1';
  const downloadDir = path.resolve(process.cwd(), '.cache', 'mongodb-memory-server');
  process.env.MONGOMS_DOWNLOAD_DIR = downloadDir;
  mongoServer = await MongoMemoryServer.create({ binary: { version: '8.2.6', downloadDir } });
  process.env.MONGO_URI = mongoServer.getUri(); await mongoose.connect(process.env.MONGO_URI);
  ({ default: app } = await import('../src/app.js'));
  ({ default: User } = await import('../src/models/User.js'));
  ({ default: RentPayment } = await import('../src/models/RentPayment.js'));
  ({ default: RentReminder } = await import('../src/models/RentReminder.js'));
  ({ default: Notification } = await import('../src/models/Notification.js'));
  ({ default: PushSubscription } = await import('../src/models/PushSubscription.js'));
  ({ default: PushDispatch } = await import('../src/models/PushDispatch.js'));
  ({ default: Task } = await import('../src/models/Task.js'));
  ({ generateDueRentReminders } = await import('../src/controllers/rentController.js'));
  ({ dispatchDuePushes, pushTaskEvent } = await import('../src/services/pushDispatcher.js'));
  const admin = await request(app).post('/api/users/register').send({ name: 'Admin', email: `np-${Date.now()}@example.com`, password: 'Password123' }).expect(201);
  adminToken = admin.body.token;
  adminId = (await request(app).get('/api/users/me').set(auth(adminToken))).body._id;
  branch = (await request(app).post('/api/branches').set(auth(adminToken)).send({ name: 'סניף א' }).expect(201)).body;
  const email = `np-mgr-${Date.now()}@example.com`;
  await request(app).post('/api/users').set(auth(adminToken)).send({ name: `Mgr-${Date.now()}`, email, password: 'Password123', accessibleBranches: [branch._id] }).expect(201);
  mgrToken = (await request(app).post('/api/users/login').send({ email, password: 'Password123' }).expect(200)).body.token;
  mgrId = (await request(app).get('/api/users/me').set(auth(mgrToken))).body._id;
}, 600000);
afterAll(async () => { await mongoose.disconnect(); if (mongoServer) await mongoServer.stop(); });

beforeEach(async () => {
  await Promise.all([RentPayment.deleteMany({}), RentReminder.deleteMany({}), Notification.deleteMany({}), PushSubscription.deleteMany({}), PushDispatch.deleteMany({}), Task.deleteMany({})]);
  await User.updateMany({}, { $unset: { notificationPrefs: 1 } });
});

describe('notification prefs API', () => {
  it('a new user has tasks, approvals and rent-end on and rent-charge off, and /me reports them', async () => {
    const me = await request(app).get('/api/users/me').set(auth(adminToken)).expect(200);
    expect(me.body.notificationPrefs).toEqual({ tasks: true, approvals: true, rentCharge: false, rentEnd: true, rentOverdue: true });
  });
  it('a user changes his own choice any time, any combination', async () => {
    let r = await request(app).put('/api/users/me/notification-prefs').set(auth(adminToken)).send({ tasks: false, rentCharge: false, rentEnd: false }).expect(200);
    expect(r.body.notificationPrefs).toEqual({ tasks: false, approvals: true, rentCharge: false, rentEnd: false, rentOverdue: true });
    r = await request(app).put('/api/users/me/notification-prefs').set(auth(adminToken)).send({ rentCharge: true, rentEnd: true }).expect(200);
    expect(r.body.notificationPrefs).toEqual({ tasks: false, approvals: true, rentCharge: true, rentEnd: true, rentOverdue: true });
    const me = await request(app).get('/api/users/me').set(auth(adminToken));
    expect(me.body.notificationPrefs).toEqual({ tasks: false, approvals: true, rentCharge: true, rentEnd: true, rentOverdue: true });
  });
  it('rejects non-boolean values', async () => {
    await request(app).put('/api/users/me/notification-prefs').set(auth(adminToken)).send({ rentCharge: 'x', rentEnd: 'x' }).expect(400);
  });
  it('a branch user can only change his task choice', async () => {
    const r = await request(app).put('/api/users/me/notification-prefs').set(auth(mgrToken)).send({ tasks: false, rentCharge: false, rentEnd: false, approvals: false }).expect(200);
    expect(r.body.notificationPrefs).toEqual({ tasks: false, approvals: true, rentCharge: false, rentEnd: true, rentOverdue: true });
  });
  it("one user's choice never changes another's", async () => {
    await request(app).put('/api/users/me/notification-prefs').set(auth(adminToken)).send({ approvals: false }).expect(200);
    const mgr = await request(app).get('/api/users/me').set(auth(mgrToken));
    expect(mgr.body.notificationPrefs.approvals).toBe(true);
  });
});

const payment = (daysFromToday, status = 'Pending') => {
  const d = new Date(israelToday().getTime() + daysFromToday * 86400000);
  return RentPayment.create({ adminId, agreementId: new mongoose.Types.ObjectId(), branchId: branch._id, authorityId: new mongoose.Types.ObjectId(), branchName: 'סניף א', dueDate: d, amount: 5000, method: 'transfer', status });
};

describe('rent payment day-before reminder', () => {
  it('is created only for payments due tomorrow (not a week before, not today, not cleared)', async () => {
    await payment(1); await payment(7); await payment(0); await payment(1, 'Cleared');
    await generateDueRentReminders();
    await generateDueRentReminders(); // idempotent
    const rows = await RentReminder.find({ rentTrigger: 'day_before_due' });
    expect(rows).toHaveLength(1);
    expect(rows[0].amount).toBe(5000);
    expect(await RentReminder.countDocuments({ rentTrigger: 'week_before_due' })).toBe(0);
  });
  it('shows in the alerts list only to users who chose rent', async () => {
    await RentReminder.create({ adminId, branchId: branch._id, rentAgreementId: new mongoose.Types.ObjectId(), rentTrigger: 'day_before_due', dueDate: new Date(), amount: 5000, status: 'Open' });
    await Notification.create({ adminId, branchId: branch._id, licenseId: new mongoose.Types.ObjectId(), triggerDays: 7, status: 'Open' });
    let list = (await request(app).get('/api/notifications').set(auth(adminToken)).expect(200)).body;
    expect(list.map((i) => i.kind)).toEqual(['License']); // rent-charge is off by default
    await request(app).put('/api/users/me/notification-prefs').set(auth(adminToken)).send({ rentCharge: true }).expect(200);
    list = (await request(app).get('/api/notifications').set(auth(adminToken)).expect(200)).body;
    expect(list.map((i) => i.kind).sort()).toEqual(['License', 'Rent']);
    await request(app).put('/api/users/me/notification-prefs').set(auth(adminToken)).send({ rentCharge: false, rentEnd: false }).expect(200);
    list = (await request(app).get('/api/notifications').set(auth(adminToken))).body;
    expect(list.map((i) => i.kind)).toEqual(['License']);
    await request(app).put('/api/users/me/notification-prefs').set(auth(adminToken)).send({ approvals: false, rentCharge: true, rentEnd: true }).expect(200);
    list = (await request(app).get('/api/notifications').set(auth(adminToken))).body;
    expect(list.map((i) => i.kind)).toEqual(['Rent']);
    await request(app).put('/api/users/me/notification-prefs').set(auth(adminToken)).send({ approvals: false, rentCharge: false, rentEnd: false }).expect(200);
    expect((await request(app).get('/api/notifications').set(auth(adminToken))).body).toEqual([]);
  });
});

const AFTER_11 = new Date('2026-11-29T10:00:00Z');
const collect = () => { const calls = []; return { calls, send: async (sub, body) => { calls.push({ endpoint: sub.endpoint, payload: JSON.parse(body) }); } }; };
const sub = (userId) => PushSubscription.create({ adminId, userId, endpoint: `https://push.example.com/${userId}`, keys: { p256dh: 'k', auth: 'a' } });

describe('push respects the choice', () => {
  it('rent charge and rent end pushes are chosen separately', async () => {
    await sub(adminId);
    await RentReminder.create({ adminId, branchId: branch._id, rentAgreementId: new mongoose.Types.ObjectId(), rentTrigger: 'week_before_series_end', seriesEndDate: new Date(), status: 'Open' });
    await User.updateOne({ _id: adminId }, { $set: { notificationPrefs: { tasks: true, approvals: true, rentCharge: true, rentEnd: false } } });
    const c = collect();
    await dispatchDuePushes({ now: AFTER_11, send: c.send });
    expect(c.calls).toHaveLength(0); // only a series-end reminder exists and rentEnd is off
  });
  it('license and rent pushes go only to users who chose them', async () => {
    await sub(adminId);
    await Notification.create({ adminId, branchId: branch._id, licenseId: new mongoose.Types.ObjectId(), triggerDays: 7, status: 'Open' });
    await RentReminder.create({ adminId, branchId: branch._id, rentAgreementId: new mongoose.Types.ObjectId(), rentTrigger: 'day_before_due', dueDate: new Date(), amount: 5000, status: 'Open' });
    await User.updateOne({ _id: adminId }, { $set: { notificationPrefs: { tasks: true, approvals: false, rentCharge: true, rentEnd: true } } });
    const c = collect();
    await dispatchDuePushes({ now: AFTER_11, send: c.send });
    expect(c.calls).toHaveLength(1);
    expect(c.calls[0].payload.tag).toBe('topic:rent');
    expect(c.calls[0].payload.title).toContain('מחר');
  });
  it('a user with approvals and rent both off gets nothing, and re-enabling does not burst old alerts', async () => {
    await sub(adminId);
    await Notification.create({ adminId, branchId: branch._id, licenseId: new mongoose.Types.ObjectId(), triggerDays: 7, status: 'Open' });
    await User.updateOne({ _id: adminId }, { $set: { notificationPrefs: { tasks: true, approvals: false, rentCharge: false, rentEnd: false } } });
    const c = collect();
    await dispatchDuePushes({ now: AFTER_11, send: c.send });
    expect(c.calls).toHaveLength(0);
    await User.updateOne({ _id: adminId }, { $set: { notificationPrefs: { tasks: true, approvals: true, rentCharge: true, rentEnd: true } } });
    await dispatchDuePushes({ now: AFTER_11, send: c.send });
    expect(c.calls).toHaveLength(0);
  });
  it('task event pushes (assigned / completed) skip users who turned tasks off', async () => {
    await sub(mgrId);
    await User.updateOne({ _id: mgrId }, { $set: { notificationPrefs: { tasks: false, approvals: true, rentCharge: true, rentEnd: true } } });
    const c = collect();
    const r = await pushTaskEvent('task-assign:t1', [mgrId], { title: 't', body: 'b', url: '/?page=tasks', tag: 'topic:tasks' }, c.send);
    expect(r.pushed).toBe(0);
    expect(c.calls).toHaveLength(0);
    await User.updateOne({ _id: mgrId }, { $set: { notificationPrefs: { tasks: true, approvals: true, rentCharge: true, rentEnd: true } } });
    const r2 = await pushTaskEvent('task-assign:t2', [mgrId], { title: 't', body: 'b', url: '/?page=tasks', tag: 'topic:tasks' }, c.send);
    expect(r2.pushed).toBe(1);
    expect(c.calls).toHaveLength(1);
  });
});
