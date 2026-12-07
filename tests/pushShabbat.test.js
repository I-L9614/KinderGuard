import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import path from 'path';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { shabbatWindow, isShabbat, blockedWindow, hebrewDate } from '../src/utils/shabbat.js';

// No push fires on Shabbat or Yom Tov. Day-based alerts and task reminders
// that come due during the holiday are held (never marked dispatched) and
// delivered by the first dispatcher run after it ends; one-off task events
// queue in PushHold and flush the same way.
let mongoServer;
let User; let Branch; let Notification; let PushSubscription; let PushDispatch; let PushHold;
let dispatchDuePushes; let pushTaskEvent;

// December 2026: Friday 4.12 candle lighting ~15:55 Israel, Saturday 5.12 havdalah ~17:17 Israel (UTC+2).
const SHABBAT_NOON = new Date('2026-12-05T10:00:00Z'); // Sat 12:00 Israel
const AFTER_HAVDALAH = new Date('2026-12-05T16:30:00Z'); // Sat 18:30 Israel, after havdalah, after 11:00
const FRIDAY_MORNING = new Date('2026-12-04T08:00:00Z'); // Fri 10:00 Israel

const il = (d) => d.toLocaleString('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit' });

beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  const downloadDir = path.resolve(process.cwd(), '.cache', 'mongodb-memory-server');
  process.env.MONGOMS_DOWNLOAD_DIR = downloadDir;
  mongoServer = await MongoMemoryServer.create({ binary: { version: '8.2.6', downloadDir } });
  await mongoose.connect(mongoServer.getUri());
  ({ default: User } = await import('../src/models/User.js'));
  ({ default: Branch } = await import('../src/models/Branch.js'));
  ({ default: Notification } = await import('../src/models/Notification.js'));
  ({ default: PushSubscription } = await import('../src/models/PushSubscription.js'));
  ({ default: PushDispatch } = await import('../src/models/PushDispatch.js'));
  ({ default: PushHold } = await import('../src/models/PushHold.js'));
  ({ dispatchDuePushes, pushTaskEvent } = await import('../src/services/pushDispatcher.js'));
}, 600000);

afterAll(async () => {
  await mongoose.disconnect();
  if (mongoServer) await mongoServer.stop();
});

let admin; let branch;
beforeEach(async () => {
  await Promise.all([User.deleteMany({}), Branch.deleteMany({}), Notification.deleteMany({}), PushSubscription.deleteMany({}), PushDispatch.deleteMany({}), PushHold.deleteMany({})]);
  admin = await User.create({ name: 'Admin', email: 'admin@example.com', password: 'x', role: 'Admin' });
  branch = await Branch.create({ name: 'גן השקמה', adminId: admin._id });
});

const subscribe = (user) => PushSubscription.create({
  adminId: user.adminId || user._id,
  userId: user._id,
  endpoint: `https://push.example.com/${user._id}`,
  keys: { p256dh: 'k', auth: 'a' },
});

const collect = () => {
  const calls = [];
  const send = async (sub, body) => { calls.push({ endpoint: sub.endpoint, payload: JSON.parse(body) }); };
  return { calls, send };
};

describe('shabbat times (Jerusalem, solar, Israel time)', () => {
  it('winter window: candle lighting mid-afternoon Friday, havdalah early evening Saturday', () => {
    const { start, end } = shabbatWindow(SHABBAT_NOON);
    expect(il(start) >= '15:30' && il(start) <= '16:15').toBe(true);
    expect(il(end) >= '16:50' && il(end) <= '17:45').toBe(true);
    expect(start.getTime()).toBeLessThan(SHABBAT_NOON.getTime());
    expect(end.getTime()).toBeGreaterThan(SHABBAT_NOON.getTime());
  });

  it('summer window drifts much later (not fixed hours)', () => {
    const { start, end } = shabbatWindow(new Date('2026-06-06T10:00:00Z')); // Shabbat 6.6.2026
    expect(il(start) >= '18:40' && il(start) <= '19:30').toBe(true);
    expect(il(end) >= '19:55' && il(end) <= '20:50').toBe(true);
  });

  it('boundaries: inside from candle lighting until havdalah, outside otherwise', () => {
    const { start, end } = shabbatWindow(SHABBAT_NOON);
    expect(isShabbat(new Date(start.getTime() - 60000))).toBe(false);
    expect(isShabbat(start)).toBe(true);
    expect(isShabbat(new Date(end.getTime() - 60000))).toBe(true);
    expect(isShabbat(end)).toBe(false);
    expect(isShabbat(FRIDAY_MORNING)).toBe(false);
  });
});

describe('no push on Shabbat', () => {
  it('holds a day-based alert during Shabbat and delivers it after havdalah, once', async () => {
    await subscribe(admin);
    const notification = await Notification.create({
      adminId: admin._id, branchId: branch._id, licenseId: new mongoose.Types.ObjectId(), triggerDays: 0, status: 'Open',
    });
    const { calls, send } = collect();
    const during = await dispatchDuePushes({ now: SHABBAT_NOON, send });
    expect(during.holidayHold).toBe(true);
    expect(calls).toHaveLength(0);
    expect(await PushDispatch.countDocuments({ key: { $regex: `^license:${notification._id}` } })).toBe(0); // not consumed
    const after = await dispatchDuePushes({ now: AFTER_HAVDALAH, send });
    expect(after.accountPushed).toBe(1);
    expect(calls).toHaveLength(1);
    expect(await PushDispatch.countDocuments({ key: `license:${notification._id}:u${admin._id}` })).toBe(1);
    const again = await dispatchDuePushes({ now: AFTER_HAVDALAH, send });
    expect(again.accountPushed).toBe(0);
    expect(calls).toHaveLength(1);
  });

  it('a task event fired on Shabbat is held, then flushed after havdalah', async () => {
    await subscribe(admin);
    const { calls, send } = collect();
    const held = await pushTaskEvent('task-assign:x', [admin._id], { title: 't', body: 'b', url: '/?page=tasks', tag: 'topic:tasks' }, send, SHABBAT_NOON);
    expect(held.held).toBe(1);
    expect(calls).toHaveLength(0);
    expect(await PushHold.countDocuments({ key: 'task-assign:x' })).toBe(1);
    // The event is deduped even while held: a retry does not double-queue or send.
    const retry = await pushTaskEvent('task-assign:x', [admin._id], { title: 't', body: 'b', url: '/?page=tasks' }, send, SHABBAT_NOON);
    expect(retry.pushed).toBe(0);
    expect(await PushHold.countDocuments({ key: 'task-assign:x' })).toBe(1);
    const after = await dispatchDuePushes({ now: AFTER_HAVDALAH, send });
    expect(after.heldFlushed).toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0].payload.title).toBe('t');
    expect(await PushHold.countDocuments({ key: 'task-assign:x' })).toBe(0);
  });

  it('sends immediately outside Shabbat as before', async () => {
    await subscribe(admin);
    const { calls, send } = collect();
    const result = await pushTaskEvent('task-assign:y', [admin._id], { title: 't', body: 'b', url: '/?page=tasks' }, send, FRIDAY_MORNING);
    expect(result.pushed).toBe(1);
    expect(calls).toHaveLength(1);
    expect(await PushHold.countDocuments({})).toBe(0);
  });
});

describe('yom tov (Israel calendar, Hebrew-date based)', () => {
  const g = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };

  it('converts known holidays to the right Hebrew dates', () => {
    expect(hebrewDate(g('2026-09-12'))).toMatchObject({ year: 5787, month: 7, day: 1 });
    expect(hebrewDate(g('2024-10-12'))).toMatchObject({ year: 5785, month: 7, day: 10 });
    expect(hebrewDate(g('2024-04-23'))).toMatchObject({ year: 5784, month: 1, day: 15 });
    expect(hebrewDate(g('2027-06-11'))).toMatchObject({ year: 5787, month: 3, day: 6 });
    expect(hebrewDate(g('2028-05-31'))).toMatchObject({ year: 5788, month: 3, day: 6 });
  });

  it('yom kippur 5787 (monday 21.9.2026): blocked all day, free the days around', () => {
    expect(blockedWindow(new Date('2026-09-20T09:00:00Z'))).toBeNull(); // sunday midday
    expect(blockedWindow(new Date('2026-09-20T16:00:00Z'))).not.toBeNull(); // sunday evening, after candle lighting
    expect(blockedWindow(new Date('2026-09-21T09:00:00Z'))).not.toBeNull(); // yom kippur midday
    expect(blockedWindow(new Date('2026-09-22T09:00:00Z'))).toBeNull(); // tuesday midday
  });

  it('rosh hashanah 5787 on shabbat+sunday merges with shabbat into one block', () => {
    expect(blockedWindow(new Date('2026-09-11T15:30:00Z'))).not.toBeNull(); // friday evening
    expect(blockedWindow(new Date('2026-09-12T10:00:00Z'))).not.toBeNull(); // shabbat + RH day 1
    expect(blockedWindow(new Date('2026-09-13T10:00:00Z'))).not.toBeNull(); // RH day 2
    expect(blockedWindow(new Date('2026-09-13T17:30:00Z'))).toBeNull(); // sunday night, after havdalah
    expect(blockedWindow(new Date('2026-09-10T10:00:00Z'))).toBeNull(); // thursday
  });

  it('pesach day 7 is blocked but chol hamoed is not', () => {
    expect(blockedWindow(new Date('2027-04-22T09:00:00Z'))).not.toBeNull(); // pesach day 1 (thursday)
    expect(blockedWindow(new Date('2027-04-25T09:00:00Z'))).toBeNull(); // chol hamoed (sunday)
    expect(blockedWindow(new Date('2027-04-28T09:00:00Z'))).not.toBeNull(); // pesach day 7 (wednesday)
    expect(blockedWindow(new Date('2027-04-29T09:00:00Z'))).toBeNull(); // thursday after
  });

  it('shavuot 5787 on friday merges with the shabbat after it', () => {
    expect(blockedWindow(new Date('2027-06-10T09:00:00Z'))).toBeNull(); // thursday midday
    expect(blockedWindow(new Date('2027-06-11T09:00:00Z'))).not.toBeNull(); // shavuot (friday)
    expect(blockedWindow(new Date('2027-06-12T10:00:00Z'))).not.toBeNull(); // shabbat
    expect(blockedWindow(new Date('2027-06-13T09:00:00Z'))).toBeNull(); // sunday
  });

  it('a yom tov alert is held and delivered after the holiday', async () => {
    await subscribe(admin);
    const notification = await Notification.create({
      adminId: admin._id, branchId: branch._id, licenseId: new mongoose.Types.ObjectId(), triggerDays: 0, status: 'Open',
    });
    const { calls, send } = collect();
    const during = await dispatchDuePushes({ now: new Date('2026-09-21T09:00:00Z'), send }); // yom kippur midday
    expect(during.holidayHold).toBe(true);
    expect(calls).toHaveLength(0);
    const after = await dispatchDuePushes({ now: new Date('2026-09-22T10:00:00Z'), send }); // tuesday noon
    expect(after.accountPushed).toBe(1);
    expect(calls).toHaveLength(1);
    expect(await PushDispatch.countDocuments({ key: `license:${notification._id}:u${admin._id}` })).toBe(1);
  });
});
