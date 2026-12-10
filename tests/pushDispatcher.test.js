import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import path from 'path';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

// Phone push dispatcher: the same alert policy as the desktop toasts
// (nativeNotify.js), enforced server-side for devices:
// - day-based license/rent alerts are held until 11:00 Israel time;
// - timed task reminders fire at their exact minute;
// - each alert is pushed once, and a first batch collapses into one summary;
// - license/rent go to the account's admins, task reminders to the creator only.
let mongoServer;
let User; let Branch; let Notification; let RentReminder; let Task; let PushSubscription; let PushDispatch;
let dispatchDuePushes;

// Israel is UTC+2 in November: 10:00 UTC is noon in Israel.
const AFTER_11 = new Date('2026-11-29T10:00:00Z'); // 12:00 Israel
const BEFORE_11 = new Date('2026-11-29T06:05:00Z'); // 08:05 Israel

beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  const downloadDir = path.resolve(process.cwd(), '.cache', 'mongodb-memory-server');
  process.env.MONGOMS_DOWNLOAD_DIR = downloadDir;
  mongoServer = await MongoMemoryServer.create({ binary: { version: '8.2.6', downloadDir } });
  await mongoose.connect(mongoServer.getUri());
  ({ default: User } = await import('../src/models/User.js'));
  ({ default: Branch } = await import('../src/models/Branch.js'));
  ({ default: Notification } = await import('../src/models/Notification.js'));
  ({ default: RentReminder } = await import('../src/models/RentReminder.js'));
  ({ default: Task } = await import('../src/models/Task.js'));
  ({ default: PushSubscription } = await import('../src/models/PushSubscription.js'));
  ({ default: PushDispatch } = await import('../src/models/PushDispatch.js'));
  ({ dispatchDuePushes } = await import('../src/services/pushDispatcher.js'));
}, 600000);

afterAll(async () => {
  await mongoose.disconnect();
  if (mongoServer) await mongoServer.stop();
});

let admin; let coManager; let manager; let branch;
beforeEach(async () => {
  await Promise.all([User.deleteMany({}), Branch.deleteMany({}), Notification.deleteMany({}), RentReminder.deleteMany({}), Task.deleteMany({}), PushSubscription.deleteMany({}), PushDispatch.deleteMany({})]);
  admin = await User.create({ name: 'Admin', email: 'admin@example.com', password: 'x', role: 'Admin' });
  coManager = await User.create({ name: 'Co', email: 'co@example.com', password: 'x', role: 'Admin', adminId: admin._id });
  manager = await User.create({ name: 'Mgr', email: 'mgr@example.com', password: 'x', role: 'Manager', adminId: admin._id });
  branch = await Branch.create({ name: 'גן השקמה', adminId: admin._id });
});

const subscribe = (user, n) => PushSubscription.create({
  adminId: user.adminId || user._id,
  userId: user._id,
  endpoint: `https://push.example.com/${user._id}-${n}`,
  keys: { p256dh: 'k', auth: 'a' },
});

const collect = () => {
  const calls = [];
  const send = async (sub, body) => { calls.push({ endpoint: sub.endpoint, payload: JSON.parse(body) }); };
  return { calls, send };
};

const licenseAlert = (over = {}) => Notification.create({
  adminId: admin._id, branchId: branch._id, licenseId: new mongoose.Types.ObjectId(), triggerDays: 7, status: 'Open', ...over,
});

describe('dispatchDuePushes - account alerts (license/rent)', () => {
  it('holds day-based alerts before 11:00 Israel time', async () => {
    await subscribe(admin, 1);
    await licenseAlert();
    const { calls, send } = collect();
    const result = await dispatchDuePushes({ now: BEFORE_11, send });
    expect(result.accountPushed).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it('pushes a single new license alert to every admin device, once', async () => {
    await subscribe(admin, 1);
    await subscribe(admin, 2);
    await subscribe(coManager, 1);
    await subscribe(manager, 1); // branch user: license alerts are not his
    const notification = await licenseAlert();
    const { calls, send } = collect();
    const first = await dispatchDuePushes({ now: AFTER_11, send });
    expect(first.accountPushed).toBe(1);
    expect(calls).toHaveLength(3);
    expect(calls.map((c) => c.endpoint).sort()).toEqual([`https://push.example.com/${admin._id}-1`, `https://push.example.com/${admin._id}-2`, `https://push.example.com/${coManager._id}-1`].sort());
    expect(calls[0].payload.title).toContain('שבוע');
    expect(calls[0].payload.url).toBe('/?page=alerts');
    expect(calls[0].payload.tag).toBe('topic:licenses'); // per-topic tray collapse
    const second = await dispatchDuePushes({ now: AFTER_11, send });
    expect(second.accountPushed).toBe(0);
    expect(calls).toHaveLength(3);
    expect(await PushDispatch.countDocuments({ key: `license:${notification._id}:u${admin._id}` })).toBe(1);
    expect(await PushDispatch.countDocuments({ key: `license:${notification._id}:u${coManager._id}` })).toBe(1);
    expect(await PushDispatch.countDocuments({ key: `license:${notification._id}:u${manager._id}` })).toBe(0); // branch user is not in the audience
  });

  it('collapses several fresh alerts into one summary push (no burst)', async () => {
    await subscribe(admin, 1);
    await licenseAlert();
    await licenseAlert({ triggerDays: 0 });
    await RentReminder.create({ adminId: admin._id, branchId: branch._id, branchName: branch.name, rentAgreementId: new mongoose.Types.ObjectId(), rentTrigger: 'series_end_day', status: 'Open' });
    const { calls, send } = collect();
    const result = await dispatchDuePushes({ now: AFTER_11, send });
    expect(result.accountPushed).toBe(3);
    expect(calls).toHaveLength(1);
    expect(calls[0].payload.body).toContain('3 התראות');
    expect(calls[0].payload.tag).toBe('topic:alerts');
  });

  it('a send that failed everywhere is retried next sweep, without re-pushing delivered users', async () => {
    await subscribe(admin, 1);
    await subscribe(coManager, 1);
    const notification = await licenseAlert();
    let failCo = true;
    const calls = [];
    const send = async (sub, body) => {
      if (failCo && sub.endpoint.includes(`${coManager._id}`)) { const e = new Error('fcm 500'); e.statusCode = 500; throw e; }
      calls.push(sub.endpoint);
    };
    const first = await dispatchDuePushes({ now: AFTER_11, send });
    expect(calls).toHaveLength(1); // admin only; the co-manager's send failed
    expect(first.accountPushed).toBe(1);
    expect(await PushDispatch.countDocuments({ key: `license:${notification._id}:u${coManager._id}` })).toBe(0);
    failCo = false;
    const second = await dispatchDuePushes({ now: AFTER_11, send });
    expect(second.accountPushed).toBe(1);
    expect(calls).toHaveLength(2); // only the co-manager retried; admin was not pushed twice
    expect(calls[1]).toContain(`${coManager._id}`);
    const third = await dispatchDuePushes({ now: AFTER_11, send });
    expect(third.accountPushed).toBe(0);
    expect(calls).toHaveLength(2);
  });

  it('a user with no subscription is marked done (nothing to retry), an unsubscribed retry does not burst', async () => {
    await licenseAlert();
    const { calls, send } = collect();
    const first = await dispatchDuePushes({ now: AFTER_11, send });
    expect(first.accountPushed).toBe(1);
    expect(calls).toHaveLength(0);
    const second = await dispatchDuePushes({ now: AFTER_11, send });
    expect(second.accountPushed).toBe(0);
  });

  it('ignores handled alerts and retired week-before rent reminders', async () => {
    await subscribe(admin, 1);
    await licenseAlert({ status: 'Resolved' });
    await RentReminder.create({ adminId: admin._id, branchId: branch._id, rentAgreementId: new mongoose.Types.ObjectId(), rentTrigger: 'week_before_due', status: 'Open' });
    const { calls, send } = collect();
    const result = await dispatchDuePushes({ now: AFTER_11, send });
    expect(result.accountPushed).toBe(0);
    expect(calls).toHaveLength(0);
  });
});

describe('dispatchDuePushes - daily summary while alerts stay open', () => {
  // A one-admin account keeps the counts unambiguous.
  beforeEach(async () => { await User.deleteOne({ _id: coManager._id }); });

  // Seeds the per-alert push as already sent yesterday (Israel time).
  const pushedYesterday = async (key, user) => PushDispatch.create({
    key: `${key}:u${user._id}`, kind: 'account',
    sentAt: new Date(AFTER_11.getTime() - 24 * 60 * 60 * 1000),
  });

  it('re-reminds with ONE summary push per day while an alert stays open', async () => {
    await subscribe(admin, 1);
    const notification = await licenseAlert();
    await pushedYesterday(`license:${notification._id}`, admin);
    const { calls, send } = collect();
    const first = await dispatchDuePushes({ now: AFTER_11, send });
    expect(first.accountPushed).toBe(0); // nothing fresh
    expect(first.dailyPushed).toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0].payload.body).toContain('ממתינה לטיפול');
    expect(calls[0].payload.tag).toBe('topic:alerts');
    expect(calls[0].payload.url).toBe('/?page=alerts');
    // Same day, next sweep: no second summary.
    const second = await dispatchDuePushes({ now: AFTER_11, send });
    expect(second.dailyPushed).toBe(0);
    expect(calls).toHaveLength(1);
    // Next day: reminded again while the alert is still open.
    const tomorrow = new Date(AFTER_11.getTime() + 24 * 60 * 60 * 1000);
    const third = await dispatchDuePushes({ now: tomorrow, send });
    expect(third.dailyPushed).toBe(1);
    expect(calls).toHaveLength(2);
  });

  it('sends no separate summary on the day the fresh alert push went out', async () => {
    await subscribe(admin, 1);
    await licenseAlert();
    const { calls, send } = collect();
    const result = await dispatchDuePushes({ now: AFTER_11, send });
    expect(result.accountPushed).toBe(1); // the fresh per-alert push
    expect(result.dailyPushed).toBe(0);
    expect(calls).toHaveLength(1);
  });

  it('respects notification preferences: a user who switched the kind off is not re-reminded', async () => {
    await User.updateOne({ _id: admin._id }, { $set: { notificationPrefs: { approvals: false } } });
    await subscribe(admin, 1);
    const notification = await licenseAlert();
    await pushedYesterday(`license:${notification._id}`, admin);
    const { calls, send } = collect();
    const result = await dispatchDuePushes({ now: AFTER_11, send });
    expect(result.dailyPushed).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it('holds the daily summary before 11:00 and when nothing is open', async () => {
    await subscribe(admin, 1);
    const notification = await licenseAlert();
    await pushedYesterday(`license:${notification._id}`, admin);
    const { calls, send } = collect();
    const before = await dispatchDuePushes({ now: BEFORE_11, send });
    expect(before.dailyPushed).toBe(0);
    expect(calls).toHaveLength(0);
    await Notification.updateOne({ _id: notification._id }, { $set: { status: 'Resolved' } });
    const resolved = await dispatchDuePushes({ now: AFTER_11, send });
    expect(resolved.dailyPushed).toBe(0);
    expect(calls).toHaveLength(0);
  });
});

describe('dispatchDuePushes - task reminders (personal)', () => {
  const timedTask = (creator, over = {}) => Task.create({
    adminId: admin._id,
    createdBy: creator._id,
    title: 'להתקשר למשרד הבריאות',
    dueDate: new Date('2026-11-29T00:00:00Z'),
    dueTime: '08:30',
    dueSetAt: new Date('2026-11-20T08:00:00Z'),
    ...over,
  });

  it('fires a timed reminder at its minute even before 11:00, to the creator only', async () => {
    await subscribe(manager, 1);
    await subscribe(admin, 1);
    await timedTask(manager);
    const { calls, send } = collect();
    const result = await dispatchDuePushes({ now: BEFORE_11, send });
    expect(result.taskPushed).toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0].endpoint).toBe(`https://push.example.com/${manager._id}-1`);
    expect(calls[0].payload.title).toContain('חצי שעה');
    expect(calls[0].payload.url).toBe('/?page=tasks');
    expect(calls[0].payload.tag).toBe('topic:tasks');
  });

  it('holds a day-based task deadline until 11:00 and pushes it once', async () => {
    await subscribe(manager, 1);
    await timedTask(manager, { dueTime: '', dueDate: new Date('2026-11-29T00:00:00Z') });
    const { calls, send } = collect();
    expect((await dispatchDuePushes({ now: BEFORE_11, send })).taskPushed).toBe(0);
    expect((await dispatchDuePushes({ now: AFTER_11, send })).taskPushed).toBe(1);
    expect(calls).toHaveLength(1);
    expect((await dispatchDuePushes({ now: AFTER_11, send })).taskPushed).toBe(0);
    expect(calls).toHaveLength(1);
  });

  it('never pushes done tasks', async () => {
    await subscribe(manager, 1);
    await timedTask(manager, { status: 'Done' });
    const { calls, send } = collect();
    const result = await dispatchDuePushes({ now: AFTER_11, send });
    expect(result.taskPushed).toBe(0);
    expect(calls).toHaveLength(0);
  });
});

describe('assigned tasks', () => {
  it('sends the reminder of an assigned task to the assignee, not the creator', async () => {
    await subscribe(manager, 1);
    await subscribe(admin, 1);
    await Task.create({
      adminId: admin._id,
      createdBy: admin._id,
      assignedTo: manager._id,
      title: 'להעביר רשימת מטלות',
      dueDate: new Date('2026-11-29T00:00:00Z'),
      dueTime: '08:30',
      dueSetAt: new Date('2026-11-20T08:00:00Z'),
    });
    const { calls, send } = collect();
    const result = await dispatchDuePushes({ now: BEFORE_11, send });
    expect(result.taskPushed).toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0].endpoint).toBe(`https://push.example.com/${manager._id}-1`);
  });

  it('pushTaskEvent pushes once per key and tags the tasks topic', async () => {
    await subscribe(manager, 1);
    const { pushTaskEvent } = await import('../src/services/pushDispatcher.js');
    const { calls, send } = collect();
    const payload = { title: 'משימה חדשה', body: 'הוקצתה לך משימה: בדיקה', url: '/?page=tasks', tag: 'topic:tasks' };
    const first = await pushTaskEvent('task-assign:one', [manager._id], payload, send);
    const again = await pushTaskEvent('task-assign:one', [manager._id], payload, send);
    expect(first.pushed).toBe(1);
    expect(again.pushed).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0].payload.tag).toBe('topic:tasks');
    expect(calls[0].payload.url).toBe('/?page=tasks');
  });
});
