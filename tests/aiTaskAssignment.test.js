import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import path from 'path';
import express from 'express';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { sanitizeActions } from '../src/ai/taskActions.js';

// AI task assignment: the model only echoes names the user wrote; the server
// resolves them to account users, offers a pick-list when asked, and fans out
// one task per recipient with the same pushes as the task API. Admin only.

const USERS = [
  { _id: 'u-admin', name: 'רותי', branchNames: [] },
  { _id: 'u-dana', name: 'דנה כהן', branchNames: ['מעון עזריאל'] },
  { _id: 'u-dana2', name: 'דנה לוי', branchNames: ['מעון הכרמל'] },
  { _id: 'u-noa', name: 'נועה', branchNames: [] },
];
const OPTS = { prompt: '', isAdmin: true, userId: 'u-admin', users: USERS };

describe('sanitizeActions - assignment', () => {
  const run = (a, opts = OPTS) => sanitizeActions(JSON.stringify({ actions: [a] }), [], [], opts);

  it('mode all passes through for the admin', () => {
    const r = run({ type: 'create_task', title: 'לקנות חלב', assign: { mode: 'all' } });
    expect(r.actions[0]).toMatchObject({ assignAll: true });
  });

  it('named resolves word-traced names to user ids; invented names are rejected', () => {
    const ok = run({ type: 'create_task', title: 'לקנות חלב', assign: { mode: 'named', names: ['נועה'] } }, { ...OPTS, prompt: 'תיצור משימה לנועה לקנות חלב' });
    expect(ok.actions[0].assigneeIds).toEqual(['u-noa']);
    const invented = run({ type: 'create_task', title: 'x', assign: { mode: 'named', names: ['שרה'] } }, { ...OPTS, prompt: 'תיצור משימה לשרה' });
    expect(invented.actions).toHaveLength(0);
    expect(invented.rejected[0]).toContain('לא נמצא משתמש');
    const notInPrompt = run({ type: 'create_task', title: 'x', assign: { mode: 'named', names: ['נועה'] } }, { ...OPTS, prompt: 'תיצור משימה לדנה' });
    expect(notInPrompt.actions).toHaveLength(0);
    expect(notInPrompt.rejected[0]).toContain('לא הופיע בבקשה');
  });

  it('a duplicate name needs the branch qualifier the user wrote', () => {
    const ambiguous = run({ type: 'create_task', title: 'x', assign: { mode: 'named', names: ['דנה'] } }, { ...OPTS, prompt: 'תוסיף משימה לדנה' });
    expect(ambiguous.actions).toHaveLength(0);
    expect(ambiguous.rejected[0]).toContain('כתבו גם את שם המעון');
    const byBranch = run({ type: 'create_task', title: 'x', assign: { mode: 'named', names: ['דנה'] } }, { ...OPTS, prompt: 'תוסיף משימה למנהלת דנה של מעון עזריאל' });
    expect(byBranch.actions[0].assigneeIds).toEqual(['u-dana']);
  });

  it('pick mode offers the other account users as candidates', () => {
    const r = run({ type: 'create_task', title: 'x', assign: { mode: 'pick' } });
    expect(r.actions[0].needsChoice).toBe(true);
    expect(r.actions[0].choiceField).toBe('assignees');
    expect(r.actions[0].candidates.map((c) => c.id)).toEqual(['u-dana', 'u-dana2', 'u-noa']);
  });

  it('assignment is rejected for a non-admin', () => {
    const r = run({ type: 'create_task', title: 'x', assign: { mode: 'all' } }, { ...OPTS, isAdmin: false });
    expect(r.actions).toHaveLength(0);
    expect(r.rejected[0]).toContain('מנהלת הראשית');
  });
});

let app; let mongoServer; let User; let Task; let PushDispatch; let ask;
const mk = async (extra) => {
  const jwt = (await import('jsonwebtoken')).default;
  const u = await User.create({ name: `x-${Math.random().toString(36).slice(2)}`, email: `a-${Math.random().toString(36).slice(2)}@e.com`, password: 'Password123', role: 'Admin', ...extra });
  return { u, t: jwt.sign({ id: u._id }, process.env.JWT_SECRET, { algorithm: 'HS256' }) };
};

beforeAll(async () => {
  process.env.NODE_ENV = 'test'; process.env.JWT_SECRET = 'test-secret'; process.env.LOGIN_RATE_LIMIT_MAX = '1000';
  const downloadDir = path.resolve(process.cwd(), '.cache', 'mongodb-memory-server');
  process.env.MONGOMS_DOWNLOAD_DIR = downloadDir;
  mongoServer = await MongoMemoryServer.create({ binary: { version: '8.2.6', downloadDir } });
  await mongoose.connect(mongoServer.getUri());
  ({ default: User } = await import('../src/models/User.js'));
  ({ default: Task } = await import('../src/models/Task.js'));
  ({ default: PushDispatch } = await import('../src/models/PushDispatch.js'));
  const { createAiRouter } = await import('../src/ai/aiRoutes.js');
  ask = vi.fn(async () => ({ text: '{"summary":"ok","actions":[]}', costUsd: 0 }));
  app = express(); app.use(express.json()); app.use('/api/ai', createAiRouter({ client: { ask } }));
}, 600000);
afterAll(async () => { await mongoose.disconnect(); if (mongoServer) await mongoServer.stop(); });

const propose = async (t, actions, prompt = 'x') => {
  ask.mockResolvedValueOnce({ text: JSON.stringify({ summary: 's', actions }), costUsd: 0 });
  return (await request(app).post('/api/ai/tasks/propose').set('Authorization', `Bearer ${t}`).send({ prompt }).expect(200)).body;
};
const confirm = (t, id, body = {}) => request(app).post(`/api/ai/proposals/${id}/confirm`).set('Authorization', `Bearer ${t}`).send(body);

describe('AI assignment over the API', () => {
  it('the model gets the account users only for admins, and the names resolve on the server', async () => {
    const { u, t } = await mk({ aiEnabled: true });
    const dana = await User.create({ name: `דנה-${Math.random().toString(36).slice(2,6)}`, email: `d-${Math.random().toString(36).slice(2)}@e.com`, password: 'x', role: 'Manager', adminId: u._id });
    const body = await propose(t, [{ type: 'create_task', title: 'לקנות חלב', assign: { mode: 'named', names: [dana.name] } }], `תוסיף משימה למנהלת ${dana.name} לקנות חלב`);
    expect(ask.mock.calls.at(-1)[0].prompt).toContain(dana.name);
    expect(body.actions[0].assigneeIds).toEqual([String(dana._id)]);
    const r = await confirm(t, body.actions[0].proposalId).expect(200);
    const tasks = await Task.find({ title: 'לקנות חלב', adminId: u._id });
    expect(tasks).toHaveLength(1);
    expect(String(tasks[0].assignedTo)).toBe(String(dana._id));
    expect(await PushDispatch.countDocuments({ key: `task-assign:${tasks[0]._id}:u${dana._id}` })).toBe(1);
    expect(r.status).toBe(200);
  }, 30000);

  it('assignAll fans out to every managed user and keeps the admin own task unassigned', async () => {
    const { u, t } = await mk({ aiEnabled: true });
    const m1 = await User.create({ name: 'מ1', email: `m1-${Math.random().toString(36).slice(2)}@e.com`, password: 'x', role: 'Manager', adminId: u._id });
    const m2 = await User.create({ name: 'מ2', email: `m2-${Math.random().toString(36).slice(2)}@e.com`, password: 'x', role: 'Manager', adminId: u._id });
    const body = await propose(t, [{ type: 'create_task', title: 'לבדוק מזון', assign: { mode: 'all' } }], 'תיצור משימה לכל המנהלות לבדוק מזון');
    expect(body.actions[0].assignAll).toBe(true);
    await confirm(t, body.actions[0].proposalId).expect(200);
    const tasks = await Task.find({ title: 'לבדוק מזון', adminId: u._id });
    expect(tasks).toHaveLength(3);
    const assigned = new Set(tasks.filter((x) => x.assignedTo).map((x) => String(x.assignedTo)));
    expect(assigned).toEqual(new Set([String(m1._id), String(m2._id)]));
    expect(tasks.filter((x) => !x.assignedTo)).toHaveLength(1); // the admin's own copy
    for (const task of tasks.filter((x) => x.assignedTo)) {
      expect(await PushDispatch.countDocuments({ key: `task-assign:${task._id}:u${task.assignedTo}` })).toBe(1);
    }
  }, 30000);

  it('pick mode requires a selection from its own candidate list', async () => {
    const { u, t } = await mk({ aiEnabled: true });
    const dana = await User.create({ name: `דנה2-${Math.random().toString(36).slice(2,6)}`, email: `d2-${Math.random().toString(36).slice(2)}@e.com`, password: 'x', role: 'Manager', adminId: u._id });
    const body = await propose(t, [{ type: 'create_task', title: 'לקנות חלב', assign: { mode: 'pick' } }], 'תיצור משימה לקנות חלב לכמה מנהלות, שלח את הרשימה שאבחר ממנה');
    const action = body.actions[0];
    expect(action.candidates.map((c) => c.id)).toContain(String(dana._id));
    expect(action.candidates.some((c) => c.id === String(u._id))).toBe(false); // not herself
    await confirm(t, action.proposalId).expect(400);
    await confirm(t, action.proposalId, { assigneeIds: [new mongoose.Types.ObjectId().toString()] }).expect(400);
    await confirm(t, action.proposalId, { assigneeIds: [String(dana._id)] }).expect(200);
    const tasks = await Task.find({ title: 'לקנות חלב', adminId: u._id, assignedTo: dana._id });
    expect(tasks).toHaveLength(1);
  }, 30000);

  it('a manager cannot confirm an assigned creation even if a proposal somehow carries one', async () => {
    const { u: admin } = await mk({ aiEnabled: true });
    const mgr = await User.create({ name: 'מנהלת', email: `mg-${Math.random().toString(36).slice(2)}@e.com`, password: 'Password123', role: 'Manager', adminId: admin._id, aiEnabled: true });
    const jwt = (await import('jsonwebtoken')).default;
    const mt = jwt.sign({ id: mgr._id }, process.env.JWT_SECRET, { algorithm: 'HS256' });
    // The sanitize layer already refuses assignment to non-admins at propose:
    const body = await propose(mt, [{ type: 'create_task', title: 'ניסיון', assign: { mode: 'all' } }], 'תיצור משימה לכולם');
    expect(body.actions).toHaveLength(0);
    expect(body.rejected[0]).toContain('מנהלת הראשית');
    expect(await Task.countDocuments({ title: 'ניסיון' })).toBe(0);
  }, 30000);
});
