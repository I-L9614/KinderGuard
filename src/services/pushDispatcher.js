import Notification from '../models/Notification.js';
import RentReminder from '../models/RentReminder.js';
import Task from '../models/Task.js';
import User from '../models/User.js';
import PushDispatch from '../models/PushDispatch.js';
import PushHold from '../models/PushHold.js';
import { pushToUsers } from './pushService.js';
import { isPushBlocked } from '../utils/shabbat.js';
import { normalizePrefs, filterByPrefs } from '../../frontend/notificationPrefs.js';
import { popupWindowOpen, dueTaskAlertItems, alertToastPayload, summaryToastPayload } from '../../frontend/nativeNotify.js';

// Phone push dispatcher. Mirrors the desktop toast policy (nativeNotify.js):
// - day-based license/rent alerts fire only from 11:00 Israel time;
// - timed task reminders fire at their exact minute;
// - every alert is pushed once (PushDispatch dedupe), never in a burst;
// - while day-based alerts stay open, one summary push per day re-reminds
//   (the desktop toasts daily; the phone's per-alert push is once-ever).
// Runs on a 15-minute interval from server.js; safe to call any time.

const date = (value) => (value ? new Date(value).toLocaleDateString('he-IL', { timeZone: 'Asia/Jerusalem' }) : '—');
const money = (value) => `₪${Number(value || 0).toLocaleString('he-IL', { maximumFractionDigits: 2 })}`;
const typeName = (licenseType) => licenseType?.name || 'אישור';
const branchName = (branch) => branch?.name || 'סניף';
const HELPERS = { typeName, branchName, date, money };

const ALERTS_URL = '/?page=alerts';
const TASKS_URL = '/?page=tasks';

// Immediate one-off push for task events (assignment, completion), with the
// same once-only guarantee as the scheduled alerts: PushDispatch dedupe first,
// then send, then mark. Exported for the task controller and AI actions.
// On Shabbat or Yom Tov nothing pushes: the event is held (PushHold) and
// the dispatcher flushes it after the holiday ends. Dedupe still marks
// immediately, so a retried event never double-sends.
export const pushTaskEvent = async (key, userIds, payload, send, now = new Date()) => {
  // Only users who chose to receive task notifications are pushed.
  const optedIn = await User.find({ _id: { $in: userIds } }).select('_id notificationPrefs');
  const ids = optedIn.filter((u) => normalizePrefs(u.notificationPrefs).tasks).map((u) => String(u._id));
  if (!ids.length) { await markDispatched([key], 'task', now); return { pushed: 0 }; }
  // Dedupe is per recipient ('<key>:u<userId>'): a user whose send failed is
  // retried on the next event/dispatch without re-pushing the users who got it.
  // The bare legacy key (pre per-user dedupe) still counts as done for everyone.
  const perUser = new Map(ids.map((uid) => [uid, `${key}:u${uid}`]));
  const done = await alreadyDispatched([key, ...perUser.values()]);
  const todo = ids.filter((uid) => !done.has(key) && !done.has(perUser.get(uid)));
  if (!todo.length) return { pushed: 0 };
  if (isPushBlocked(now)) {
    await PushHold.updateOne({ key }, { $setOnInsert: { key, userIds: todo, payload } }, { upsert: true });
    await markDispatched(todo.map((uid) => perUser.get(uid)), 'task', now);
    return { pushed: 0, held: todo.length };
  }
  let pushed = 0;
  for (const uid of todo) {
    const r = await pushToUsers([uid], payload, send);
    // Nothing to retry when the user has no subscription; a real send that
    // failed everywhere (sent 0 of N) stays unmarked so the next sweep retries.
    if (r.sent > 0 || r.attempted === 0) { await markDispatched([perUser.get(uid)], 'task', now); pushed += 1; }
  }
  return { pushed };
};

const alreadyDispatched = async (keys) => {
  if (!keys.length) return new Set();
  const rows = await PushDispatch.find({ key: { $in: keys } }).select('key');
  return new Set(rows.map((row) => row.key));
};

// `at` defaults to wall-clock now; the dispatcher passes its sweep time so the
// record always reflects the logical dispatch moment (tests run the sweep
// against a fixed clock).
const markDispatched = async (keys, kind, at = new Date()) => {
  for (const key of keys) {
    await PushDispatch.updateOne({ key }, { $setOnInsert: { key, kind, sentAt: at } }, { upsert: true });
  }
};

// License/rent alerts belong to every full-access user of the account (the
// general admin and co-managers), exactly like the notifications inbox.
const adminAudience = async (adminId) => {
  return User.find({ role: 'Admin', $or: [{ _id: adminId }, { adminId }] }).select('_id notificationPrefs');
};

// Day-based account alerts (permits + rent). Cold start (nothing ever pushed
// for this account) collapses into ONE summary push, like the desktop's first
// refresh of a session, so enabling push never bursts old alerts.
const dispatchAccountAlerts = async (now, send) => {
  if (!popupWindowOpen(now)) return { pushed: 0 };
  const [licenses, rents] = await Promise.all([
    Notification.find({ status: 'Open' }).populate('branchId', 'name').populate({ path: 'licenseId', populate: { path: 'licenseTypeId', select: 'name' } }),
    RentReminder.find({ status: 'Open', rentTrigger: { $ne: 'week_before_due' } }),
  ]);
  const items = [
    ...licenses.map((item) => ({ item: { ...item.toObject(), kind: 'License' }, key: `license:${item._id}`, adminId: item.adminId })),
    ...rents.map((item) => ({ item: { ...item.toObject(), kind: 'Rent' }, key: `rent:${item._id}`, adminId: item.adminId })),
  ];
  const done = await alreadyDispatched(items.map((x) => x.key));
  const fresh = items.filter((x) => !done.has(x.key));
  if (!fresh.length) return { pushed: 0 };

  const byAdmin = new Map();
  for (const x of fresh) {
    const id = String(x.adminId);
    if (!byAdmin.has(id)) byAdmin.set(id, []);
    byAdmin.get(id).push(x);
  }

  // Dedupe is per alert AND per recipient ('<key>:u<userId>'): if one admin's
  // send fails everywhere, only his copy is retried on the next sweep - the
  // others are not pushed twice. Bare keys written before per-user dedupe
  // still count as done for the whole audience.
  let pushed = 0;
  for (const [adminId, group] of byAdmin) {
    const audience = await adminAudience(adminId);
    if (!audience.length) continue;
    let anyDispatched = false;
    for (const user of audience) {
      // Each user is pushed only the kinds he chose (approvals / rent).
      const mine = group.filter((x) => filterByPrefs(user.notificationPrefs, [x.item]).length);
      // Kinds he switched off count as handled for him, so switching a kind
      // back on later never bursts old alerts (same rule as task reminders).
      const notMine = group.filter((x) => !mine.includes(x));
      if (notMine.length) await markDispatched(notMine.map((x) => `${x.key}:u${user._id}`), 'account', now);
      const keys = new Map(mine.map((x) => [x.key, `${x.key}:u${user._id}`]));
      const done = await alreadyDispatched([...mine.map((x) => x.key), ...keys.values()]);
      const todoForUser = mine.filter((x) => !done.has(x.key) && !done.has(keys.get(x.key)));
      if (!todoForUser.length) continue;
      // Several new alerts at once (typical on the first run after enabling
      // push) collapse into one summary instead of a burst of banners.
      // The tag is per TOPIC, not per item: the phone replaces the previous
      // notification of the same topic instead of stacking them, and the app
      // clears a topic's tray entry when its screen is opened.
      let payload;
      if (todoForUser.length === 1) {
        const p = alertToastPayload(todoForUser[0].item, HELPERS);
        payload = { title: p.title, body: p.body, url: ALERTS_URL, tag: todoForUser[0].item.kind === 'Rent' ? 'topic:rent' : 'topic:licenses' };
      } else {
        const p = summaryToastPayload(todoForUser.length);
        payload = { title: p.title, body: p.body, url: ALERTS_URL, tag: 'topic:alerts' };
      }
      const r = await pushToUsers([user._id], payload, send);
      // Mark delivered users (and users with no subscription - nothing to
      // retry for them). A send that failed everywhere stays unmarked so the
      // next sweep retries this user only.
      if (r.sent > 0 || r.attempted === 0) {
        await markDispatched(todoForUser.map((x) => keys.get(x.key)), 'account', now);
        anyDispatched = true;
      }
    }
    if (anyDispatched) pushed += group.length;
  }
  return { pushed };
};

// Task reminders are personal: each user is pushed only about tasks he
// created, on the same deadline/reminder rules as the desktop app.
const dispatchTaskAlerts = async (now, send) => {
  const tasks = await Task.find({ status: { $ne: 'Done' }, dueDate: { $ne: null } });
  if (!tasks.length) return { pushed: 0 };
  const windowOpen = popupWindowOpen(now);
  const byUser = new Map();
  for (const task of tasks) {
    const uid = String(task.assignedTo || task.createdBy); // reminders go to the task owner: the assignee, else the creator
    if (!byUser.has(uid)) byUser.set(uid, []);
    byUser.get(uid).push(task);
  }
  const prefUsers = await User.find({ _id: { $in: [...byUser.keys()] } }).select('_id notificationPrefs');
  const tasksOptedIn = new Set(prefUsers.filter((u) => normalizePrefs(u.notificationPrefs).tasks).map((u) => String(u._id)));
  let pushed = 0;
  for (const [userId, userTasks] of byUser) {
    const items = dueTaskAlertItems(userTasks.map((t) => ({ ...t.toObject(), editable: true })), now);
    const allowed = items.filter((item) => windowOpen || item.timed);
    if (!allowed.length) continue;
    const keys = allowed.map((item) => `task:${item._id}:${userId}`);
    const done = await alreadyDispatched(keys);
    const fresh = allowed.filter((item, i) => !done.has(keys[i]));
    if (!tasksOptedIn.has(userId)) {
      // Opted out: nothing is pushed, but the reminders count as handled so turning tasks back on never bursts old ones.
      await markDispatched(fresh.map((item) => `task:${item._id}:${userId}`), 'task', now);
      continue;
    }
    for (const item of fresh) {
      const p = alertToastPayload(item, HELPERS);
      const r = await pushToUsers([userId], { title: p.title, body: p.body, url: TASKS_URL, tag: 'topic:tasks' }, send);
      // Mark only a send that went through (or a user with no subscription):
      // a fully failed send stays fresh so the next sweep retries it.
      if (r.sent > 0 || r.attempted === 0) {
        await markDispatched([`task:${item._id}:${userId}`], 'task', now);
        pushed += 1;
      }
    }
  }
  return { pushed };
};

// Daily re-reminder: while day-based alerts stay open, each account user gets
// ONE summary push per day (from 11:00 Israel, same gate as the desktop's
// daily toast). Skipped on days he already got a fresh alert push - that push
// is today's reminder. Dedupe key is per user per Israel day, so a failed send
// retries on the next sweep of the same day without double-pushing anyone.
const dispatchDailySummary = async (now, send) => {
  if (!popupWindowOpen(now)) return { pushed: 0 };
  const [licenses, rents] = await Promise.all([
    Notification.find({ status: 'Open' }).populate('branchId', 'name').populate({ path: 'licenseId', populate: { path: 'licenseTypeId', select: 'name' } }),
    RentReminder.find({ status: 'Open', rentTrigger: { $ne: 'week_before_due' } }),
  ]);
  const items = [
    ...licenses.map((item) => ({ item: { ...item.toObject(), kind: 'License' }, key: `license:${item._id}`, adminId: item.adminId })),
    ...rents.map((item) => ({ item: { ...item.toObject(), kind: 'Rent' }, key: `rent:${item._id}`, adminId: item.adminId })),
  ];
  if (!items.length) return { pushed: 0 };
  const todayStr = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
  const byAdmin = new Map();
  for (const x of items) {
    const id = String(x.adminId);
    if (!byAdmin.has(id)) byAdmin.set(id, []);
    byAdmin.get(id).push(x);
  }
  let pushed = 0;
  for (const [adminId, group] of byAdmin) {
    const audience = await adminAudience(adminId);
    if (!audience.length) continue;
    for (const user of audience) {
      // Only the kinds he chose count: a user who switched every open kind off
      // is not reminded (same rule as the per-alert pushes).
      const mine = group.filter((x) => filterByPrefs(user.notificationPrefs, [x.item]).length);
      if (!mine.length) continue;
      const dailyKey = `daily-summary:u${user._id}:${todayStr}`;
      const rows = await PushDispatch.find({ key: { $in: [dailyKey, ...mine.map((x) => `${x.key}:u${user._id}`)] } }).select('key sentAt');
      if (rows.some((r) => r.key === dailyKey)) continue;
      const pushedToday = rows.some((r) => r.key !== dailyKey && r.sentAt && new Date(r.sentAt).toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' }) === todayStr);
      if (pushedToday) continue;
      const p = summaryToastPayload(mine.length);
      const r = await pushToUsers([user._id], { title: p.title, body: p.body, url: ALERTS_URL, tag: 'topic:alerts' }, send);
      if (r.sent > 0 || r.attempted === 0) { await markDispatched([dailyKey], 'account', now); pushed += 1; }
    }
  }
  return { pushed };
};

export const dispatchDuePushes = async ({ now = new Date(), send } = {}) => {
  // Nothing pushes on Shabbat or Yom Tov. Scheduled alerts are NOT marked
  // dispatched while the holiday lasts, so the first run after it ends picks
  // them up as fresh (several collapse into one summary, never a burst).
  if (isPushBlocked(now)) return { holidayHold: true, accountPushed: 0, taskPushed: 0, heldFlushed: 0 };
  // Flush pushes held during the holiday (task events) before the regular sweep.
  const held = await PushHold.find().sort({ createdAt: 1 });
  let heldFlushed = 0;
  for (const hold of held) {
    // A user whose resend failed everywhere stays in the hold for the next
    // sweep; users without a subscription or with a successful send drop out.
    const remaining = [];
    for (const uid of hold.userIds) {
      const r = await pushToUsers([uid], hold.payload, send);
      if (r.sent > 0 || r.attempted === 0) heldFlushed += 1; else remaining.push(uid);
    }
    if (remaining.length) await PushHold.updateOne({ _id: hold._id }, { $set: { userIds: remaining } });
    else await PushHold.deleteOne({ _id: hold._id });
  }
  const account = await dispatchAccountAlerts(now, send);
  const tasks = await dispatchTaskAlerts(now, send);
  const daily = await dispatchDailySummary(now, send);
  return { accountPushed: account.pushed, taskPushed: tasks.pushed, dailyPushed: daily.pushed, heldFlushed };
};
