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
// - every alert is pushed once (PushDispatch dedupe), never in a burst.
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
  const done = await alreadyDispatched([key]);
  if (done.has(key)) return { pushed: 0 };
  // Only users who chose to receive task notifications are pushed.
  const optedIn = await User.find({ _id: { $in: userIds } }).select('_id notificationPrefs');
  const ids = optedIn.filter((u) => normalizePrefs(u.notificationPrefs).tasks).map((u) => String(u._id));
  if (!ids.length) { await markDispatched([key], 'task'); return { pushed: 0 }; }
  if (isPushBlocked(now)) {
    await PushHold.updateOne({ key }, { $setOnInsert: { key, userIds: ids, payload } }, { upsert: true });
    await markDispatched([key], 'task');
    return { pushed: 0, held: ids.length };
  }
  await pushToUsers(ids, payload, send);
  await markDispatched([key], 'task');
  return { pushed: ids.length };
};

const alreadyDispatched = async (keys) => {
  if (!keys.length) return new Set();
  const rows = await PushDispatch.find({ key: { $in: keys } }).select('key');
  return new Set(rows.map((row) => row.key));
};

const markDispatched = async (keys, kind) => {
  for (const key of keys) {
    await PushDispatch.updateOne({ key }, { $setOnInsert: { key, kind, sentAt: new Date() } }, { upsert: true });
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

  let pushed = 0;
  for (const [adminId, group] of byAdmin) {
    const audience = await adminAudience(adminId);
    if (!audience.length) continue;
    for (const user of audience) {
      // Each user is pushed only the kinds he chose (approvals / rent).
      const mine = group.filter((x) => filterByPrefs(user.notificationPrefs, [x.item]).length);
      if (!mine.length) continue;
      // Several new alerts at once (typical on the first run after enabling
      // push) collapse into one summary instead of a burst of banners.
      // The tag is per TOPIC, not per item: the phone replaces the previous
      // notification of the same topic instead of stacking them, and the app
      // clears a topic's tray entry when its screen is opened.
      let payload;
      if (mine.length === 1) {
        const p = alertToastPayload(mine[0].item, HELPERS);
        payload = { title: p.title, body: p.body, url: ALERTS_URL, tag: mine[0].item.kind === 'Rent' ? 'topic:rent' : 'topic:licenses' };
      } else {
        const p = summaryToastPayload(mine.length);
        payload = { title: p.title, body: p.body, url: ALERTS_URL, tag: 'topic:alerts' };
      }
      await pushToUsers([user._id], payload, send);
    }
    await markDispatched(group.map((x) => x.key), 'account');
    pushed += group.length;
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
      await markDispatched(fresh.map((item) => `task:${item._id}:${userId}`), 'task');
      continue;
    }
    for (const item of fresh) {
      const p = alertToastPayload(item, HELPERS);
      await pushToUsers([userId], { title: p.title, body: p.body, url: TASKS_URL, tag: 'topic:tasks' }, send);
      pushed += 1;
    }
    await markDispatched(fresh.map((item) => `task:${item._id}:${userId}`), 'task');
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
    await pushToUsers(hold.userIds, hold.payload, send);
    await PushHold.deleteOne({ _id: hold._id });
    heldFlushed += hold.userIds.length;
  }
  const account = await dispatchAccountAlerts(now, send);
  const tasks = await dispatchTaskAlerts(now, send);
  return { accountPushed: account.pushed, taskPushed: tasks.pushed, heldFlushed };
};
