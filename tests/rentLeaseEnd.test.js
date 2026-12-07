import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import path from 'path';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import RentAgreement from '../src/models/RentAgreement.js';
import RentPayment from '../src/models/RentPayment.js';
import RentReminder from '../src/models/RentReminder.js';
import RentAudit from '../src/models/RentAudit.js';
import Branch from '../src/models/Branch.js';
import { generateDueRentReminders, scheduleRentPayments, applySeriesHandoverToAll } from '../src/controllers/rentController.js';
import { reconcileBranchDeletions } from '../src/services/licenseCleanup.js';
import { israelToday, israelParts } from '../src/utils/israelTime.js';

let app;
let mongoServer;
let token;
let adminId;
let branchId;
let authorityId;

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
  const admin = await request(app).post('/api/users/register').send({ name: 'Admin', email: `lease-${Date.now()}@example.com`, password: 'Password123' }).expect(201);
  token = admin.body.token;
  adminId = admin.body.id;
  const branch = await request(app).post('/api/branches').set(auth()).send({ name: 'גן שמש' }).expect(201);
  branchId = branch.body._id;
  const authority = await request(app).post('/api/rent/authorities').set(auth()).send({ name: 'מועצה אזורית שפיר' }).expect(201);
  authorityId = authority.body._id;
}, 600000);

afterAll(async () => { await mongoose.disconnect(); if (mongoServer) await mongoServer.stop(); });

const mk = (extra) => request(app).post('/api/rent/agreements').set(auth()).send({ branchId, authorityId, monthlyAmount: 1000, frequency: 'monthly', paymentMethod: 'cheque', firstDueDate: daysFromNow(5), ...extra });

describe('Lease end date and cheque series are independent', () => {
  it('lease end caps the schedule; series end does not', async () => {
    const res = await mk({ endDate: daysFromNow(70), chequeSeries: { depositedCount: 12, seriesEndDate: daysFromNow(300) } }).expect(201);
    expect(new Date(res.body.endDate).getTime()).toBe(daysFromNow(70).getTime());
    const rows = await RentPayment.find({ agreementId: res.body._id }).sort({ dueDate: 1 });
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((p) => p.dueDate <= daysFromNow(70))).toBe(true);
  });

  it('payments inside the series window start Handed; later ones stay Pending', async () => {
    const res = await mk({ chequeSeries: { depositedCount: 3, seriesEndDate: daysFromNow(70) } }).expect(201);
    const rows = await RentPayment.find({ agreementId: res.body._id }).sort({ dueDate: 1 });
    for (const p of rows) expect(p.status).toBe(p.dueDate <= daysFromNow(70) ? 'Handed' : 'Pending');
    expect(rows.some((p) => p.status === 'Handed')).toBe(true);
    expect(rows.some((p) => p.status === 'Pending')).toBe(true);
  });

  it('recording a series on an existing agreement flips pending rows in the window, never cleared ones', async () => {
    const res = await mk({}).expect(201);
    const rows = await RentPayment.find({ agreementId: res.body._id }).sort({ dueDate: 1 });
    await RentPayment.updateOne({ _id: rows[0]._id }, { $set: { status: 'Cleared', clearedAt: new Date() } });
    await request(app).patch(`/api/rent/agreements/${res.body._id}`).set(auth()).send({ chequeSeries: { depositedCount: 3, seriesEndDate: daysFromNow(70) } }).expect(200);
    const after = await RentPayment.find({ agreementId: res.body._id }).sort({ dueDate: 1 });
    expect(after[0].status).toBe('Cleared');
    expect(after[1].status).toBe('Handed');
    expect(after[after.length - 1].status).toBe('Pending');
    expect(await RentAudit.countDocuments({ action: 'series_covers_payment', paymentId: after[1]._id })).toBe(1);
  });

  it('setting a lease end prunes untouched future rows, keeps handed ones, and clearing it restores the schedule', async () => {
    const res = await mk({}).expect(201);
    const before = await RentPayment.countDocuments({ agreementId: res.body._id });
    const rows = await RentPayment.find({ agreementId: res.body._id }).sort({ dueDate: 1 });
    const last = rows[rows.length - 1];
    await RentPayment.updateOne({ _id: last._id }, { $set: { status: 'Handed' } });
    await request(app).patch(`/api/rent/agreements/${res.body._id}`).set(auth()).send({ endDate: daysFromNow(40) }).expect(200);
    const mid = await RentPayment.find({ agreementId: res.body._id });
    expect(mid.length).toBeLessThan(before);
    expect(mid.some((p) => String(p._id) === String(last._id))).toBe(true);
    await request(app).patch(`/api/rent/agreements/${res.body._id}`).set(auth()).send({ endDate: null }).expect(200);
    expect(await RentPayment.countDocuments({ agreementId: res.body._id })).toBe(before);
  });

  it('rejects an invalid lease end date', async () => {
    await mk({ endDate: 'not-a-date' }).expect(400);
  });

  it('lease-end reminder is created at 30/7/0 stages, independent of the series, and re-arms when the date moves', async () => {
    const res = await mk({ endDate: daysFromNow(20), chequeSeries: { depositedCount: 12, seriesEndDate: daysFromNow(300) } }).expect(201);
    await generateDueRentReminders();
    const a = await RentReminder.find({ rentAgreementId: res.body._id });
    expect(a.map((r) => r.rentTrigger)).toEqual(['month_before_lease_end']);
    await request(app).patch(`/api/rent/agreements/${res.body._id}`).set(auth()).send({ endDate: daysFromNow(5) }).expect(200);
    const b = await RentReminder.find({ rentAgreementId: res.body._id });
    expect(b.find((r) => r.rentTrigger === 'month_before_lease_end').status).toBe('Resolved');
    expect(b.find((r) => r.rentTrigger === 'week_before_lease_end').status).toBe('Open');
  });

  it('an agreement without a lease end behaves as before (no lease reminder)', async () => {
    const res = await mk({ chequeSeries: { depositedCount: 2, seriesEndDate: daysFromNow(15) } }).expect(201);
    const r = await RentReminder.find({ rentAgreementId: res.body._id });
    expect(r.map((x) => x.rentTrigger)).toEqual(['month_before_series_end']);
  });
});

describe('Reminder catch-up after downtime', () => {
  it('a series end that passed up to 7 days ago still gets its end-day reminder', async () => {
    const res = await mk({ chequeSeries: { depositedCount: 2, seriesEndDate: daysFromNow(-3) } }).expect(201);
    await generateDueRentReminders();
    const rows = await RentReminder.find({ rentAgreementId: res.body._id, rentTrigger: { $in: ['month_before_series_end', 'week_before_series_end', 'series_end_day'] } });
    expect(rows.map((r) => r.rentTrigger)).toEqual(['series_end_day']);
    expect(rows[0].status).toBe('Open');
  });

  it('a lease end that passed 3 days ago gets its end-day reminder; 10 days ago does not', async () => {
    const recent = await mk({ endDate: daysFromNow(-3) }).expect(201);
    const older = await mk({ endDate: daysFromNow(-10) }).expect(201);
    await generateDueRentReminders();
    const a = await RentReminder.find({ rentAgreementId: recent.body._id, rentTrigger: { $in: ['month_before_lease_end', 'week_before_lease_end', 'lease_end_day'] } });
    expect(a.map((r) => r.rentTrigger)).toEqual(['lease_end_day']);
    expect(await RentReminder.countDocuments({ rentAgreementId: older.body._id, rentTrigger: { $in: ['month_before_lease_end', 'week_before_lease_end', 'lease_end_day'] } })).toBe(0);
  });
});

describe('Auto-handover for existing series, with per-payment override', () => {
  it('the sweep flips pending rows inside an existing series window, and a reverted payment stays pending', async () => {
    const res = await mk({}).expect(201);
    await RentAgreement.updateOne({ _id: res.body._id }, { $set: { chequeSeries: { depositedCount: 3, seriesEndDate: daysFromNow(70) } } });
    expect(await applySeriesHandoverToAll()).toBeGreaterThan(0);
    const mid = await RentPayment.find({ agreementId: res.body._id }).sort({ dueDate: 1 });
    expect(mid[0].status).toBe('Handed');
    expect(mid[mid.length - 1].status).toBe('Pending');
    // Exceptional case: this cheque was not actually given - return it to pending.
    await request(app).post(`/api/rent/payments/${mid[0]._id}/revert`).set(auth()).send({ reason: 'הצ\'ק לא נמסר בפועל' }).expect(200);
    expect((await RentPayment.findById(mid[0]._id)).status).toBe('Pending');
    expect(await RentAudit.countDocuments({ action: 'revert_payment', paymentId: mid[0]._id })).toBe(1);
    // The sweep must not undo the documented exception.
    await applySeriesHandoverToAll();
    expect((await RentPayment.findById(mid[0]._id)).status).toBe('Pending');
    expect((await RentPayment.findById(mid[1]._id)).status).toBe('Handed');
  });

  it('sweep is idempotent and skips cleared rows', async () => {
    const res = await mk({ chequeSeries: { depositedCount: 3, seriesEndDate: daysFromNow(70) } }).expect(201);
    const rows = await RentPayment.find({ agreementId: res.body._id }).sort({ dueDate: 1 });
    await RentPayment.updateOne({ _id: rows[0]._id }, { $set: { status: 'Cleared', clearedAt: new Date() } });
    const first = await applySeriesHandoverToAll();
    expect(first).toBe(0);
    expect((await RentPayment.findById(rows[0]._id)).status).toBe('Cleared');
  });
});
