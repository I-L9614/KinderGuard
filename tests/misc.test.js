import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import path from 'path';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import MiscPayment from '../src/models/MiscPayment.js';
import MiscAudit from '../src/models/MiscAudit.js';
import { israelToday } from '../src/utils/israelTime.js';

let app;
let mongoServer;
let token;
let managerToken;
let branchId;

const daysFromNow = (days) => { const d = israelToday(); d.setUTCDate(d.getUTCDate() + days); return d; };
const auth = () => ({ Authorization: `Bearer ${token}` });

beforeAll(async () => {
  process.env.NODE_ENV = 'test'; process.env.JWT_SECRET = 'test-secret'; process.env.REFRESH_TOKEN_TTL_MS = '2592000000';
  process.env.S3_BUCKET_NAME = 'test-bucket'; process.env.S3_REGION = 'us-east-1';
  const downloadDir = path.resolve(process.cwd(), '.cache', 'mongodb-memory-server');
  process.env.MONGOMS_DOWNLOAD_DIR = downloadDir;
  mongoServer = await MongoMemoryServer.create({ binary: { version: '8.2.6', downloadDir } });
  process.env.MONGO_URI = mongoServer.getUri(); await mongoose.connect(process.env.MONGO_URI);
  ({ default: app } = await import('../src/app.js'));
  const admin = await request(app).post('/api/users/register').send({ name: 'Admin', email: `misc-${Date.now()}@example.com`, password: 'Password123' }).expect(201);
  token = admin.body.token;
  const branch = await request(app).post('/api/branches').set(auth()).send({ name: 'גן רקפת' }).expect(201);
  branchId = branch.body._id;
  const mgrEmail = `misc-mgr-${Date.now()}@example.com`;
  await request(app).post('/api/users').set(auth()).send({ name: 'BranchUser', email: mgrEmail, password: 'Password123', role: 'Manager', accessibleBranches: [branch.body._id] }).expect(201);
  const login = await request(app).post('/api/users/login').send({ email: mgrEmail, password: 'Password123' }).expect(200);
  managerToken = login.body.token;
}, 600000);

afterAll(async () => { await mongoose.disconnect(); if (mongoServer) await mongoServer.stop(); });

describe('Misc payments - suppliers', () => {
  it('creates a supplier, rejects a duplicate name, renames it', async () => {
    const s = await request(app).post('/api/misc/suppliers').set(auth()).send({ name: 'קבלן תחזוקה בע״מ', notes: 'תחזוקה שוטפת' }).expect(201);
    await request(app).post('/api/misc/suppliers').set(auth()).send({ name: 'קבלן  תחזוקה   בע״מ' }).expect(409);
    const renamed = await request(app).patch(`/api/misc/suppliers/${s.body._id}`).set(auth()).send({ name: 'קבלן תחזוקה חדש', notes: '' }).expect(200);
    expect(renamed.body.name).toBe('קבלן תחזוקה חדש');
  });

  it('refuses to delete a supplier that has payments, deletes an empty one', async () => {
    const s = await request(app).post('/api/misc/suppliers').set(auth()).send({ name: 'ספק חשמל' }).expect(201);
    await request(app).post('/api/misc/payments').set(auth()).send({ supplierId: s.body._id, method: 'cheque', amount: 1200, dueDate: daysFromNow(10), description: 'תיקון לוח חשמל' }).expect(201);
    await request(app).delete(`/api/misc/suppliers/${s.body._id}`).set(auth()).expect(409);
    const empty = await request(app).post('/api/misc/suppliers').set(auth()).send({ name: 'ספק בלי תשלומים' }).expect(201);
    await request(app).delete(`/api/misc/suppliers/${empty.body._id}`).set(auth()).expect(200);
  });
});

describe('Misc payments - status flow', () => {
  it('cheque: pending -> handed -> cleared; revert walks back and is audited', async () => {
    const res = await request(app).post('/api/misc/payments').set(auth()).send({ method: 'cheque', amount: 500, dueDate: daysFromNow(5), description: 'מים מינרלים' }).expect(201);
    expect(res.body.supplierName).toBe('');
    expect(res.body.status).toBe('Pending');
    const handed = await request(app).post(`/api/misc/payments/${res.body._id}/handed`).set(auth()).expect(200);
    expect(handed.body.status).toBe('Handed');
    const cleared = await request(app).post(`/api/misc/payments/${res.body._id}/cleared`).set(auth()).expect(200);
    expect(cleared.body.status).toBe('Cleared');
    await request(app).post(`/api/misc/payments/${res.body._id}/revert`).set(auth()).send({ reason: 'הצ\'ק חזר' }).expect(200);
    let p = await MiscPayment.findById(res.body._id);
    expect(p.status).toBe('Handed'); // cleared cheque with a recorded handover returns to handed
    await request(app).post(`/api/misc/payments/${res.body._id}/revert`).set(auth()).expect(200);
    p = await MiscPayment.findById(res.body._id);
    expect(p.status).toBe('Pending');
    expect(await MiscAudit.countDocuments({ paymentId: p._id, action: 'revert_payment' })).toBe(2);
  });

  it('transfer: pending -> cleared directly, handed is refused', async () => {
    const res = await request(app).post('/api/misc/payments').set(auth()).send({ method: 'transfer', amount: 800, dueDate: daysFromNow(3) }).expect(201);
    await request(app).post(`/api/misc/payments/${res.body._id}/handed`).set(auth()).expect(400);
    const cleared = await request(app).post(`/api/misc/payments/${res.body._id}/cleared`).set(auth()).expect(200);
    expect(cleared.body.status).toBe('Cleared');
  });

  it('validates amount, date and method', async () => {
    await request(app).post('/api/misc/payments').set(auth()).send({ method: 'cash', amount: 10, dueDate: daysFromNow(1) }).expect(400);
    await request(app).post('/api/misc/payments').set(auth()).send({ method: 'cheque', amount: -5, dueDate: daysFromNow(1) }).expect(400);
    await request(app).post('/api/misc/payments').set(auth()).send({ method: 'cheque', amount: 10, dueDate: 'not-a-date' }).expect(400);
  });

  it('edit keeps the original in the audit trail; cleared payments cannot be edited', async () => {
    const res = await request(app).post('/api/misc/payments').set(auth()).send({ method: 'cheque', amount: 300, dueDate: daysFromNow(7), description: 'ציוד משרדי' }).expect(201);
    const edited = await request(app).patch(`/api/misc/payments/${res.body._id}`).set(auth()).send({ method: 'transfer', amount: 350, dueDate: daysFromNow(8), description: 'ציוד משרדי ונייר', reason: 'עדכון מול הספק' }).expect(200);
    expect(edited.body.amount).toBe(350);
    const audit = await MiscAudit.findOne({ paymentId: res.body._id, action: 'edit_payment' });
    expect(audit.before.amount).toBe(300);
    expect(audit.reason).toBe('עדכון מול הספק');
    await request(app).post(`/api/misc/payments/${res.body._id}/cleared`).set(auth()).expect(200);
    await request(app).patch(`/api/misc/payments/${res.body._id}`).set(auth()).send({ method: 'transfer', amount: 999, dueDate: daysFromNow(8) }).expect(409);
  });

  it('cancel keeps the row as Cancelled with an audit entry, and lists skip it', async () => {
    const res = await request(app).post('/api/misc/payments').set(auth()).send({ method: 'cheque', amount: 100, dueDate: daysFromNow(2) }).expect(201);
    await request(app).post(`/api/misc/payments/${res.body._id}/cancel`).set(auth()).send({ reason: 'נרשם בטעות' }).expect(200);
    const p = await MiscPayment.findById(res.body._id);
    expect(p.status).toBe('Cancelled');
    expect(await MiscAudit.countDocuments({ paymentId: p._id, action: 'cancel_payment' })).toBe(1);
    const list = await request(app).get('/api/misc/payments').set(auth()).expect(200);
    expect(list.body.some((x) => x._id === res.body._id)).toBe(false);
  });

  it('branch users (Manager role) cannot see or touch misc payments at all', async () => {
    await request(app).get('/api/misc/payments').set({ Authorization: `Bearer ${managerToken}` }).expect(403);
    await request(app).get('/api/misc/suppliers').set({ Authorization: `Bearer ${managerToken}` }).expect(403);
    await request(app).post('/api/misc/suppliers').set({ Authorization: `Bearer ${managerToken}` }).send({ name: 'x' }).expect(403);
  });
});

describe('Misc payments - optional branch and supplier archive', () => {
  it('a payment can carry an optional branch of this account; unknown branches are refused; editing can clear it', async () => {
    const res = await request(app).post('/api/misc/payments').set(auth()).send({ method: 'transfer', amount: 410, dueDate: daysFromNow(4), branchId }).expect(201);
    expect(res.body.branchName).toBe('גן רקפת');
    await request(app).post('/api/misc/payments').set(auth()).send({ method: 'transfer', amount: 410, dueDate: daysFromNow(4), branchId: '64b000000000000000000000' }).expect(404);
    const none = await request(app).post('/api/misc/payments').set(auth()).send({ method: 'transfer', amount: 5, dueDate: daysFromNow(4) }).expect(201);
    expect(none.body.branchId).toBeNull();
    const cleared = await request(app).patch(`/api/misc/payments/${res.body._id}`).set(auth()).send({ method: 'transfer', amount: 410, dueDate: daysFromNow(4), branchId: null }).expect(200);
    expect(cleared.body.branchName).toBe('');
  });
  it('archiving hides a supplier from new payments but keeps history; restore brings it back', async () => {
    const s = await request(app).post('/api/misc/suppliers').set(auth()).send({ name: 'ספק לארכיון' }).expect(201);
    const old = await request(app).post('/api/misc/payments').set(auth()).send({ supplierId: s.body._id, method: 'cheque', amount: 90, dueDate: daysFromNow(6) }).expect(201);
    await request(app).post(`/api/misc/suppliers/${s.body._id}/archive`).set(auth()).expect(200);
    const list = await request(app).get('/api/misc/suppliers').set(auth()).expect(200);
    expect(list.body.find((x) => x._id === s.body._id).archived).toBe(true);
    await request(app).post('/api/misc/payments').set(auth()).send({ supplierId: s.body._id, method: 'cheque', amount: 91, dueDate: daysFromNow(6) }).expect(409);
    // existing payment keeps its supplier and can still be edited and cleared
    await request(app).patch(`/api/misc/payments/${old.body._id}`).set(auth()).send({ supplierId: s.body._id, method: 'cheque', amount: 95, dueDate: daysFromNow(6) }).expect(200);
    await request(app).post(`/api/misc/payments/${old.body._id}/cleared`).set(auth()).expect(200);
    await request(app).post(`/api/misc/suppliers/${s.body._id}/restore`).set(auth()).expect(200);
    await request(app).post('/api/misc/payments').set(auth()).send({ supplierId: s.body._id, method: 'cheque', amount: 92, dueDate: daysFromNow(6) }).expect(201);
    await request(app).post(`/api/misc/suppliers/${s.body._id}/archive`).set({ Authorization: `Bearer ${managerToken}` }).expect(403);
  });
});
