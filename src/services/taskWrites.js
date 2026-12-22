import mongoose from 'mongoose';
import User from '../models/User.js';
import Task from '../models/Task.js';

// Match task creation against user removal on the same MongoDB documents.
// Merely reading users and then inserting tasks leaves a gap: a delete can
// snapshot the task list before a concurrent assignment inserts a new row.
// Writes to the participant rows force one transaction to retry. Never expose
// this internal counter in account data, and don't change profile timestamps.
export const lockTaskUsers = async (adminId, participantIds, session) => {
  for (const id of [...new Set(participantIds.filter(Boolean).map(String))].sort()) {
    const match = await User.updateOne({ _id: id, $or: [{ _id: adminId }, { adminId }] }, { $inc: { taskRevision: 1 } }, { session, timestamps: false });
    if (!match.matchedCount) {
      const error = new Error('אחד המשתמשים במשימה כבר אינו זמין. רעננו את הרשימה ובחרו מחדש.');
      error.statusCode = 409;
      throw error;
    }
  }
};

export const insertTeamTasks = async (docs) => {
  if (!docs.length) return [];
  try {
    return await mongoose.connection.transaction(async (session) => {
      await lockTaskUsers(docs[0].adminId, docs.flatMap((task) => [task.createdBy, task.assignedTo]), session);
      return Task.insertMany(docs, { session });
    });
  } catch (error) {
    // Existing standalone-only development installations can still create
    // tasks; the user deletion endpoint never deletes on a standalone DB.
    if ((error.code ?? error.originalError?.code) === 20 && /Transaction numbers are only allowed|does not support retryable writes/i.test(error.message)) return Task.insertMany(docs);
    throw error;
  }
};
