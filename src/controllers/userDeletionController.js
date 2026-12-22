import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import User from '../models/User.js';
import Task from '../models/Task.js';
import { lockTaskUsers } from '../services/taskWrites.js';
import LoginLockout from '../models/LoginLockout.js';
import RefreshToken from '../models/RefreshToken.js';
import PasswordResetToken from '../models/PasswordResetToken.js';
import StepUpGrant from '../models/StepUpGrant.js';
import StepUpFail from '../models/StepUpFail.js';
import AiProposal, { StepUpFail as AiStepUpFail } from '../models/AiProposal.js';
import AiUserUsage from '../models/AiUserUsage.js';
import HistoricalBatch from '../models/HistoricalBatch.js';
import PushSubscription from '../models/PushSubscription.js';
import PushHold from '../models/PushHold.js';
import PushDispatch from '../models/PushDispatch.js';
import { getAdminId } from '../utils/access.js';
import { nameKey } from '../utils/nameKey.js';
import logger from '../utils/logger.js';

const notFound = 'המשתמש לא נמצא.';
const protectedAccount = 'אי אפשר למחוק את החשבון שממנו התחברתם או את חשבון הבעלים.';
const tasksMessage = 'למשתמש יש משימות. בחרו מה לעשות בכל משימה ואשרו שוב כדי להמשיך.';

export const deleteManagedUser = async (req, res) => {
  const adminId = getAdminId(req.user);
  const targetId = req.params.id;
  if (!mongoose.isObjectIdOrHexString(targetId)) return res.status(404).json({ message: notFound });
  const normalizedId = new mongoose.Types.ObjectId(targetId);
  if (normalizedId.equals(req.user._id) || normalizedId.equals(adminId)) {
    return res.status(400).json({ message: protectedAccount });
  }

  // Atomic on the hosted replica set. Do not fall back to partial deletes on
  // standalone deployments: the account and its unique email are released
  // only when cleanup commits. Every account-specific lookup uses its old ID.
  const result = await mongoose.connection.transaction(async (session) => {
    const scope = { _id: normalizedId, adminId };
    const target = await User.findOne(scope).select('email name').session(session).lean();
    if (!target) return { status: 404, message: notFound };
    const id = target._id;

    const scopedTasks = { adminId, $or: [{ createdBy: id }, { assignedTo: id }] };
    const tasks = await Task.find(scopedTasks).select('title status createdBy assignedTo updatedAt').sort('_id').session(session).lean();
    const supplied = req.body?.confirmTasks;
    if (tasks.length) {
      const teammates = await User.find({ _id: { $ne: id }, $or: [{ _id: adminId }, { adminId }] }).select('name role').sort('name _id').session(session).lean();
      const byId = new Map(teammates.map((u) => [String(u._id), u]));
      if (byId.get(String(adminId))?.role !== 'Admin') return { status: 409, message: 'לא נמצא בעל חשבון לניהול המשימות. החשבון לא נמחק.' };
      const affected = tasks.map((t) => {
        const authored = t.createdBy.equals(id);
        const kind = authored ? (t.assignedTo && !t.assignedTo.equals(id) ? 'outgoing' : 'personal') : 'incoming';
        const teammate = byId.get(String(kind === 'outgoing' ? t.assignedTo : t.createdBy));
        const options = kind === 'personal' ? ['delete', 'transfer'] : [
          ...(teammate ? [kind === 'incoming' ? 'return' : 'keep'] : []), 'transfer', 'delete',
        ];
        return { id: String(t._id), title: t.title, status: t.status, kind, teammate: teammate?.name, options };
      });
      // Bind the extra confirmation to the preview snapshot. A change to an
      // assignment, task, or eligible user requires a new review.
      const confirmTasks = createHash('sha256').update(JSON.stringify([req.user._id, id, tasks, teammates])).digest('hex');
      const preview = { confirmTasks, affected, candidates: teammates.map((u) => ({ id: String(u._id), name: u.name })) };
      const selections = req.body?.selections;
      if (supplied !== confirmTasks || !Array.isArray(selections) || selections.length !== affected.length) {
        return { status: 409, message: tasksMessage, preview };
      }
      const byTask = new Map(selections.map((choice) => [choice?.id, choice]));
      if (byTask.size !== affected.length || affected.some((t) => {
        const choice = byTask.get(t.id);
        return !t.options.includes(choice?.action) || (choice.action === 'transfer' && !byId.has(choice.recipientId));
      })) return { status: 409, message: tasksMessage, preview };

      const operations = tasks.map((t, i) => {
        const kind = affected[i].kind;
        const { action, recipientId } = byTask.get(String(t._id));
        const filter = { _id: t._id, adminId };
        if (action === 'delete') return { deleteOne: { filter } };
        const createdBy = kind === 'incoming' && byId.has(String(t.createdBy)) ? t.createdBy : adminId;
        const recipient = action === 'transfer' ? byId.get(recipientId)._id : action === 'keep' ? t.assignedTo : null;
        return { updateOne: { filter, update: { $set: {
          createdBy,
          assignedTo: recipient && !recipient.equals(createdBy) ? recipient : null,
          ownershipAdjusted: action === 'return' ? 'returned' : 'transferred',
          ...(kind !== 'incoming' ? { previousCreatorId: id } : {}),
        } } } };
      });
      const participants = operations.flatMap(({ updateOne }) => updateOne ? [updateOne.update.$set.createdBy, updateOne.update.$set.assignedTo] : []);
      await lockTaskUsers(adminId, [id, ...participants], session);
      await Task.bulkWrite(operations, { session, ordered: true });
      const removedTaskIds = operations.flatMap(({ deleteOne }) => deleteOne ? [String(deleteOne.filter._id)] : []);
      if (removedTaskIds.length) {
        const eventKeys = removedTaskIds.flatMap((taskId) => [`task-assign:${taskId}`, `task-done:${taskId}`]);
        await PushHold.deleteMany({ key: { $in: eventKeys } }, { session });
        const eventPrefixes = removedTaskIds.map((taskId) => new RegExp(`^(?:task-(?:assign|done):${taskId}(?::|$)|task:task-${taskId}-)`));
        await PushDispatch.deleteMany({ key: { $in: eventPrefixes } }, { session });
      }
    } else if (supplied !== undefined) {
      return { status: 409, message: 'רשימת המשימות השתנתה. סגרו את החלון ופתחו שוב את אישור המחיקה.' };
    }

    await User.deleteOne(scope, { session });
    await RefreshToken.deleteMany({ user: id }, { session });
    await PasswordResetToken.deleteMany({ user: id }, { session });
    await StepUpGrant.deleteMany({ user: id }, { session });
    await StepUpFail.deleteMany({ userId: id }, { session });
    await AiStepUpFail.deleteMany({ userId: id }, { session });
    await LoginLockout.deleteMany({ email: { $in: [`user:${id}`, target.email, `id:${target.email}`, `id:${nameKey(target.name)}`] } }, { session });
    await AiProposal.deleteMany({ adminId, userId: id }, { session });
    await AiUserUsage.deleteMany({ adminId, userId: id }, { session });
    await HistoricalBatch.deleteMany({ adminId, userId: id }, { session });
    await PushSubscription.deleteMany({ adminId, userId: id }, { session });
    await PushHold.deleteMany({ userIds: [id] }, { session });
    await PushHold.updateMany({ userIds: id }, { $pull: { userIds: id } }, { session });
    await PushDispatch.deleteMany({ key: new RegExp(`:u?${id}(?::|$)`) }, { session });
    // Shared branch and rent records, including their operational audit
    // history and former actor IDs, are not owned by individual users.
    return { status: 200 };
  });
  if (result.status !== 200) return res.status(result.status).json({ message: result.message, ...(result.preview ? { preview: result.preview } : {}) });
  logger.info(`user.deleted by=${req.user._id} target=${normalizedId}`);
  return res.json({ deleted: true });
};
