import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import path from 'path';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';

// Manager-assigned tasks: the admin hands a task to one user, several users,
// or everyone. The assignee sees it, moves its status only, and the manager
// gets a completion push plus an in-app unseen-completions badge.

let app;
let mongoServer;
let adminToken;
let adminId;
let managerToken;
let managerId;
let secondToken;
let secondId;
let PushDispatch;

const auth = (token) => (req) => req.set('Authorization', `Bearer ${token}`);

beforeAll(async () => {
  process.env.NODE_ENV = 'test'; process.env.JWT_SECRET = 'test-secret'; process.env.REFRESH_TOKEN_TTL_MS = '2592000000';
  process.env.S3_BUCKET_NAME = 'test-bucket'; process.env.S3_REGION = 'us-east-1';
  const downloadDir = path.resolve(process.cwd(), '.cache', 'mongodb-memory-server');
  process.env.MONGOMS_DOWNLOAD_DIR = downloadDir;
  mongoServer = await MongoMemoryServer.create({ binary: { version: '8.2.6', downloadDir } });
  process.env.MONGO_URI = mongoServer.getUri(); await mongoose.connect(process.env.MONGO_URI);
  ({ default: app } = await import('../src/app.js'));
  ({ default: PushDispatch } = await import('../src/models/PushDispatch.js'));
  const admin = await request(app).post('/api/users/register').send({ name: 'Admin', email: `assign-admin-${Date.now()}@example.com`, password: 'Password123' }).expect(201);
  adminToken = admin.body.token;
  adminId = admin.body.user?._id || admin.body._id || admin.body.id;
  const createUser = async (name) => {
    const email = `assign-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
    await request(app).post('/api/users').set('Authorization', `Bearer ${adminToken}`).send({ name, email, password: 'Password123', accessibleBranches: [] }).expect(201);
    const login = await request(app).post('/api/users/login').send({ email, password: 'Password123' }).expect(200);
    return { token: login.body.token, id: login.body.user?._id || login.body._id || login.body.id };
  };
  ({ token: managerToken, id: managerId } = await createUser('Dana'));
  ({ token: secondToken, id: secondId } = await createUser('Noa'));
}, 600000);

afterAll(async () => { await mongoose.disconnect(); if (mongoServer) await mongoServer.stop(); });


describe('co-admin assignment (every admin can assign to anyone, including self and the owner)', () => {
  let coToken; let coId;
  beforeAll(async () => {
    const email = `assign-co-${Date.now()}@example.com`;
    await request(app).post('/api/users').set('Authorization', `Bearer ${adminToken}`).send({ name: 'CoAdmin', email, password: 'Password123', role: 'Admin' }).expect(201);
    const login = await request(app).post('/api/users/login').send({ email, password: 'Password123' }).expect(200);
    coToken = login.body.token;
    coId = login.body.user?._id || login.body._id || login.body.id;
  });

  it('the assignable-users list holds every account user: owner, co-admin self, and managers', async () => {
    const res = await request(app).get('/api/tasks/assignable-users').set('Authorization', `Bearer ${coToken}`).expect(200);
    const ids = res.body.map((u) => String(u._id));
    expect(ids).toContain(String(adminId));
    expect(ids).toContain(String(managerId));
    expect(ids).toContain(String(coId));
    expect(res.body.find((u) => String(u._id) === String(coId))?.isSelf).toBe(true);
    expect(res.body.find((u) => String(u._id) === String(adminId))?.isSelf).toBe(false);
    await request(app).get('/api/tasks/assignable-users').set('Authorization', `Bearer ${managerToken}`).expect(403);
  }, 30000);

  it('the managed-users list now hides the caller, not the owner', async () => {
    const res = await request(app).get('/api/users').set('Authorization', `Bearer ${coToken}`).expect(200);
    const ids = res.body.map((u) => String(u._id));
    expect(ids).toContain(String(adminId));
    expect(ids).not.toContain(String(coId));
  }, 30000);

  it('a co-admin assigns to the owner, to a manager, and to herself (an own task)', async () => {
    const toOwner = await request(app).post('/api/tasks').set('Authorization', `Bearer ${coToken}`)
      .send({ title: 'משימה לבעל החשבון', assignees: [adminId] }).expect(201);
    expect(String(toOwner.body.assignedTo?._id || toOwner.body.assignedTo)).toBe(String(adminId));
    const toSelf = await request(app).post('/api/tasks').set('Authorization', `Bearer ${coToken}`)
      .send({ title: 'משימה לעצמי', assignees: [coId] }).expect(201);
    expect(toSelf.body.assignedTo ?? null).toBe(null);
    // The owner assignment pushed; the self-assignment is an ordinary own task (no push).
    expect(await PushDispatch.find({ key: { $regex: `^task-assign:${toOwner.body._id}:` } })).toHaveLength(1);
    expect(await PushDispatch.find({ key: { $regex: `^task-assign:${toSelf.body._id}` } })).toHaveLength(0);
  }, 30000);

  it('assignAll from a co-admin fans out to the owner too', async () => {
    const created = await request(app).post('/api/tasks').set('Authorization', `Bearer ${coToken}`)
      .send({ title: 'משימה לכולם מהמנהלת השותפה', assignAll: true }).expect(201);
    const targets = created.body.map((t) => String(t.assignedTo?._id || t.assignedTo || ''));
    expect(targets).toContain(String(adminId));
  }, 30000);
});

describe('creating assigned tasks', () => {
  it('assigns to one user: the assignee sees it, others do not', async () => {
    const created = await request(app).post('/api/tasks').set('Authorization', `Bearer ${adminToken}`)
      .send({ title: 'לסדר את המחסן', assignees: [managerId] }).expect(201);
    expect(created.body.assignedTo?._id || created.body.assignedTo).toBe(String(managerId));
    const mine = await request(app).get('/api/tasks').set('Authorization', `Bearer ${managerToken}`).expect(200);
    const hit = mine.body.find((t) => t.title === 'לסדר את המחסן');
    expect(hit).toBeTruthy();
    expect(hit.editable).toBe(false);
    expect(hit.assignedTo?.name).toBe('Dana');
    const others = await request(app).get('/api/tasks').set('Authorization', `Bearer ${secondToken}`).expect(200);
    expect(others.body.some((t) => t.title === 'לסדר את המחסן')).toBe(false);
    const admins = await request(app).get('/api/tasks').set('Authorization', `Bearer ${adminToken}`).expect(200);
    expect(admins.body.some((t) => t.title === 'לסדר את המחסן')).toBe(true);
  }, 30000);

  it('fans out to several recipients and records one assignment push per task', async () => {
    const created = await request(app).post('/api/tasks').set('Authorization', `Bearer ${adminToken}`)
      .send({ title: 'למלא טופס בריאות', assignees: [managerId, secondId] }).expect(201);
    expect(Array.isArray(created.body)).toBe(true);
    expect(created.body).toHaveLength(2);
    const marks = await PushDispatch.find({ key: { $regex: '^task-assign:' } });
    expect(marks.length).toBeGreaterThanOrEqual(2);
  }, 30000);

  it('assignAll creates one task per managed user and keeps the admin own task unassigned', async () => {
    const before = await request(app).get('/api/tasks?scope=all').set('Authorization', `Bearer ${adminToken}`).expect(200);
    const created = await request(app).post('/api/tasks').set('Authorization', `Bearer ${adminToken}`)
      .send({ title: 'משימה לכולם', assignAll: true }).expect(201);
    expect(created.body.length).toBeGreaterThanOrEqual(3); // admin + Dana + Noa
    const adminsCopy = created.body.find((t) => !t.assignedTo);
    expect(adminsCopy).toBeTruthy();
    const after = await request(app).get('/api/tasks?scope=all').set('Authorization', `Bearer ${adminToken}`).expect(200);
    expect(after.body.length - before.body.length).toBe(created.body.length);
  }, 30000);

  it('rejects assignment by a non-admin and assignment to outsiders', async () => {
    await request(app).post('/api/tasks').set('Authorization', `Bearer ${managerToken}`)
      .send({ title: 'ניסיון', assignees: [secondId] }).expect(403);
    await request(app).post('/api/tasks').set('Authorization', `Bearer ${adminToken}`)
      .send({ title: 'ניסיון', assignees: [new mongoose.Types.ObjectId()] }).expect(400);
    // A manager creating a plain task still works.
    await request(app).post('/api/tasks').set('Authorization', `Bearer ${managerToken}`).send({ title: 'משימה עצמית' }).expect(201);
  }, 30000);
});

describe('editing assigned tasks', () => {
  const assignOne = async () => {
    const created = await request(app).post('/api/tasks').set('Authorization', `Bearer ${adminToken}`)
      .send({ title: 'משימה לעריכה', notes: 'מקורי', assignees: [managerId] }).expect(201);
    return created.body._id;
  };

  it('the assignee moves the status only', async () => {
    const id = await assignOne();
    await request(app).patch(`/api/tasks/${id}`).set('Authorization', `Bearer ${managerToken}`)
      .send({ status: 'In_Progress' }).expect(200);
    await request(app).patch(`/api/tasks/${id}`).set('Authorization', `Bearer ${managerToken}`)
      .send({ title: 'כותרת אחרת' }).expect(403);
    await request(app).patch(`/api/tasks/${id}`).set('Authorization', `Bearer ${managerToken}`)
      .send({ status: 'Done', notes: 'גניבה' }).expect(403);
    const view = await request(app).get('/api/tasks').set('Authorization', `Bearer ${managerToken}`).expect(200);
    const task = view.body.find((t) => t._id === id);
    expect(task.status).toBe('In_Progress');
    expect(task.title).toBe('משימה לעריכה');
  }, 30000);

  it('the creator keeps full edit and delete; the assignee cannot delete', async () => {
    const id = await assignOne();
    await request(app).patch(`/api/tasks/${id}`).set('Authorization', `Bearer ${adminToken}`)
      .send({ title: 'כותרת מעודכנת' }).expect(200);
    await request(app).delete(`/api/tasks/${id}`).set('Authorization', `Bearer ${managerToken}`).expect(403);
    await request(app).delete(`/api/tasks/${id}`).set('Authorization', `Bearer ${secondToken}`).expect(404);
    await request(app).delete(`/api/tasks/${id}`).set('Authorization', `Bearer ${adminToken}`).expect(200);
  }, 30000);
});

describe('completion notice and viewed marker', () => {
  it('marks one completion push per task and records lastTasksViewedAt', async () => {
    const created = await request(app).post('/api/tasks').set('Authorization', `Bearer ${adminToken}`)
      .send({ title: 'לנקות את החצר', assignees: [managerId] }).expect(201);
    const id = created.body._id;
    await request(app).patch(`/api/tasks/${id}`).set('Authorization', `Bearer ${managerToken}`).send({ status: 'Done' }).expect(200);
    const marks = await PushDispatch.find({ key: { $regex: `^task-done:${id}:` } });
    expect(marks).toHaveLength(1);
    // Reopen and close again: still one completion push (idempotency key).
    await request(app).patch(`/api/tasks/${id}`).set('Authorization', `Bearer ${adminToken}`).send({ status: 'To_Do' }).expect(200);
    await request(app).patch(`/api/tasks/${id}`).set('Authorization', `Bearer ${managerToken}`).send({ status: 'Done' }).expect(200);
    expect(await PushDispatch.countDocuments({ key: { $regex: `^task-done:${id}:` } })).toBe(1);
    // The manager opened the tasks tab: the viewed timestamp is set.
    const meBefore = await request(app).get('/api/users/me').set('Authorization', `Bearer ${adminToken}`).expect(200);
    await request(app).post('/api/tasks/viewed').set('Authorization', `Bearer ${adminToken}`).expect(200);
    const meAfter = await request(app).get('/api/users/me').set('Authorization', `Bearer ${adminToken}`).expect(200);
    expect(meAfter.body.lastTasksViewedAt).toBeTruthy();
    expect(new Date(meAfter.body.lastTasksViewedAt).getTime()).toBeGreaterThanOrEqual(new Date(meBefore.body.lastTasksViewedAt || 0).getTime());
  }, 30000);

  it('closing an own task sends no completion push', async () => {
    const created = await request(app).post('/api/tasks').set('Authorization', `Bearer ${managerToken}`).send({ title: 'עצמית לסגירה' }).expect(201);
    await request(app).patch(`/api/tasks/${created.body._id}`).set('Authorization', `Bearer ${managerToken}`).send({ status: 'Done' }).expect(200);
    expect(await PushDispatch.countDocuments({ key: { $regex: `^task-done:${created.body._id}` } })).toBe(0);
  }, 30000);
});
