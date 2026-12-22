import Task from '../models/Task.js';
import { insertTeamTasks } from '../services/taskWrites.js';
import Branch from '../models/Branch.js';
import { getAdminId } from '../utils/access.js';
import User from '../models/User.js';
import { visibleTasksFilter } from '../utils/taskScope.js';
import { pushTaskEvent } from '../services/pushDispatcher.js';

// Tasks are personal by design: a branch user only ever sees the tasks he
// created. The general admin defaults to her own tasks and can widen to a
// read-only team view with ?scope=all. Only the creator may update or delete
// a task, including when the admin looks at someone else's task.
import { israelWallInstant } from '../utils/israelTime.js';
const timeProblem = (date, time) => (time && date && israelWallInstant(date, time).status === 'gap' ? 'השעה הזו לא קיימת ביום שינוי השעון בישראל. בחרו שעה אחרת.' : null);
const ownScope = (user) => ({ adminId: getAdminId(user), createdBy: user._id });

const validateBranch = async (user, branchId) => {
  if (!branchId) return null;
  const branch = await Branch.findOne({ _id: branchId, adminId: getAdminId(user) });
  if (!branch) return 'הסניף לא נמצא';
  if (user.role === 'Manager' && !user.accessibleBranches.some((id) => String(id) === String(branch._id))) {
    return 'אין לכם גישה לסניף הזה';
  }
  return null;
};

export const listTasks = async (req, res) => {
  const filter = req.user.role === 'Admin' && req.query.scope === 'all'
    ? { adminId: getAdminId(req.user) }
    : { adminId: getAdminId(req.user), ...visibleTasksFilter(req.user._id) };
  if (req.query.status) filter.status = req.query.status;
  const tasks = await Task.find(filter)
    .sort({ createdAt: -1 })
    .populate('createdBy', 'name')
    .populate('assignedTo', 'name')
    .populate('branchId', 'name');
  res.json(tasks.map((task) => ({ ...task.toObject(), editable: String(task.createdBy?._id || task.createdBy) === String(req.user._id) })));
};

export const createTask = async (req, res) => {
  const { title, notes = '', dueDate = null, branchId = null, dueTime = '' } = req.body;
  if (dueTime && !dueDate) return res.status(400).json({ message: 'שעת יעד דורשת תאריך יעד' });
  if (timeProblem(dueDate, dueTime)) return res.status(400).json({ message: timeProblem(dueDate, dueTime) });
  const branchError = await validateBranch(req.user, branchId);
  if (branchError) return res.status(400).json({ message: branchError });
  // Manager assignment: only the general admin hands a task to others.
  // `assignAll` fans out to one task per managed user (the admin included);
  // otherwise `assignees` lists recipient ids. A task the admin gives herself
  // stays an ordinary own task (assignedTo null).
  const { assignAll, assignees } = req.body;
  let recipients = null;
  if (assignAll || (Array.isArray(assignees) && assignees.length)) {
    if (req.user.role !== 'Admin') return res.status(403).json({ message: 'רק המנהלת הראשית יכולה להקצות משימות' });
    const managed = await User.find({ $or: [{ _id: getAdminId(req.user) }, { adminId: getAdminId(req.user) }] }).select('_id');
    const managedIds = new Set(managed.map((u) => String(u._id)));
    if (assignAll) recipients = [...managedIds];
    else {
      const ids = [...new Set(assignees.map((id) => String(id)))];
      if (ids.some((id) => !managedIds.has(id))) return res.status(400).json({ message: 'אפשר להקצות משימה רק למשתמשים בחשבון' });
      recipients = ids;
    }
  }
  const base = {
    adminId: getAdminId(req.user),
    createdBy: req.user._id,
    title,
    notes,
    dueDate: dueDate || null,
    dueTime: dueDate ? (dueTime || '') : '',
    dueSetAt: dueDate ? new Date() : null,
    branchId: branchId || null,
  };
  const docs = recipients === null
    ? [{ ...base, assignedTo: null }]
    : recipients.map((id) => ({ ...base, assignedTo: id === String(req.user._id) ? null : id }));
  const created = await insertTeamTasks(docs);
  for (const task of created.filter((t) => t.assignedTo)) {
    await pushTaskEvent(`task-assign:${task._id}`, [task.assignedTo], {
      title: 'משימה חדשה',
      body: `הוקצתה לך משימה: ${task.title}`,
      url: '/?page=tasks',
      tag: 'topic:tasks',
    });
  }
  const populated = await Task.find({ _id: { $in: created.map((t) => t._id) } }).populate('createdBy', 'name').populate('assignedTo', 'name').populate('branchId', 'name');
  res.status(201).json(populated.length === 1 ? { ...populated[0].toObject(), editable: true } : populated.map((t) => ({ ...t.toObject(), editable: true })));
};

const findVisibleTask = async (req, res) => {
  const task = await Task.findOne({ _id: req.params.id, adminId: getAdminId(req.user), ...visibleTasksFilter(req.user._id) });
  if (!task) {
    res.status(404).json({ message: 'המשימה לא נמצאה' });
    return null;
  }
  return task;
};

export const updateTask = async (req, res) => {
  const task = await findVisibleTask(req, res);
  if (!task) return;
  const isCreator = String(task.createdBy) === String(req.user._id);
  const isAssignee = task.assignedTo && String(task.assignedTo) === String(req.user._id);
  // An assignee only moves the status; everything else stays with the creator.
  if (!isCreator) {
    if (!isAssignee) return res.status(403).json({ message: 'רק מי שפתח את המשימה יכול לעדכן אותה.' });
    const statusOnly = Object.keys(req.body).every((key) => key === 'status');
    if (!statusOnly || req.body.status === undefined) return res.status(403).json({ message: 'אפשר לעדכן רק את סטטוס המשימה שהוקצתה לך' });
  }
  const wasDone = task.status === 'Done';
  const { title, notes, status, dueDate, branchId, dueTime } = req.body;
  if (branchId !== undefined && isCreator) {
    const branchError = await validateBranch(req.user, branchId);
    if (branchError) return res.status(400).json({ message: branchError });
    task.branchId = branchId || null;
  }
  if (title !== undefined && isCreator) task.title = title;
  if (notes !== undefined && isCreator) task.notes = notes;
  if ((dueDate !== undefined || dueTime !== undefined) && isCreator) {
    const nextDate = dueDate !== undefined ? (dueDate || null) : task.dueDate;
    const nextTime = nextDate ? (dueTime !== undefined ? (dueTime || '') : (task.dueTime || '')) : '';
    if (dueTime && !nextDate) return res.status(400).json({ message: 'שעת יעד דורשת תאריך יעד' });
    if (timeProblem(nextDate, nextTime)) return res.status(400).json({ message: timeProblem(nextDate, nextTime) });
    const before = `${task.dueDate ? new Date(task.dueDate).toISOString().slice(0, 10) : ''}|${task.dueTime || ''}`;
    const after = `${nextDate ? new Date(nextDate).toISOString().slice(0, 10) : ''}|${nextTime}`;
    task.dueDate = nextDate; task.dueTime = nextTime;
    if (before !== after) task.dueSetAt = nextDate ? new Date() : null;
  }
  if (status !== undefined) {
    task.status = status;
    task.completedAt = status === 'Done' ? new Date() : null;
  }
  const fields = Object.fromEntries(task.modifiedPaths().map((key) => [key, task.get(key)]));
  if (Object.keys(fields).length) {
    const changed = await Task.updateOne({ _id: task._id, adminId: task.adminId, createdBy: task.createdBy, assignedTo: task.assignedTo, updatedAt: task.updatedAt }, { $set: fields });
    if (!changed.matchedCount) return res.status(409).json({ message: 'המשימה השתנתה. רעננו את הרשימה ונסו שוב.' });
  }
  // Completion notice to the manager who assigned it, once per task.
  if (!wasDone && task.status === 'Done' && task.assignedTo && String(task.createdBy) !== String(task.assignedTo)) {
    const doer = await User.findById(task.assignedTo).select('name');
    await pushTaskEvent(`task-done:${task._id}`, [task.createdBy], {
      title: 'משימה הושלמה',
      body: `${doer?.name || 'משתמש'} סיימ/ה: ${task.title}`,
      url: '/?page=tasks',
      tag: 'topic:tasks',
    });
  }
  res.json(task);
};

export const deleteTask = async (req, res) => {
  const task = await findVisibleTask(req, res);
  if (!task) return;
  if (String(task.createdBy) !== String(req.user._id)) return res.status(403).json({ message: 'רק מי שפתח את המשימה יכול למחוק אותה.' });
  const removed = await Task.deleteOne({ _id: task._id, adminId: task.adminId, createdBy: task.createdBy, assignedTo: task.assignedTo, updatedAt: task.updatedAt });
  if (!removed.deletedCount) return res.status(409).json({ message: 'המשימה השתנתה. רעננו את הרשימה ונסו שוב.' });
  res.json({ deleted: true });
};

// The manager opened the tasks tab: clear the unseen-completions badge.
export const markTasksViewed = async (req, res) => {
  await User.updateOne({ _id: req.user._id }, { $set: { lastTasksViewedAt: new Date() } });
  res.json({ viewed: true });
};
