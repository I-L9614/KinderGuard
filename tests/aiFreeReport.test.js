// Free-form AI reports: spec validation (allowlists, role gate, word tracing) and safe execution.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import path from 'path';
import express from 'express';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { parseFreeSpec, runFreeReport } from '../src/ai/freeReport.js';
import { runReport } from '../src/ai/reportReads.js';

const ADMIN = { role: 'Admin' };
const MANAGER = { role: 'Manager' };

describe('parseFreeSpec', () => {
  it('builds a rent_payments spec with dates and defaults metric to sum when grouped', () => {
    const r = parseFreeSpec('{"entity":"rent_payments","from":"2026-03-01","to":"2026-05-31","groupBy":"branch","title":"שכירות אביב"}', ADMIN, 'כמה שכירות ממרץ עד מאי לפי סניף');
    expect(r.spec).toMatchObject({ entity: 'rent_payments', from: '2026-03-01', to: '2026-05-31', groupBy: 'branch', metric: 'sum', title: 'שכירות אביב' });
  });
  it('passes a model clarify question through, and null entity/unknown entity become null', () => {
    expect(parseFreeSpec('{"clarify":"לאיזה חודש?"}', ADMIN, 'דוח').clarify).toBe('לאיזה חודש?');
    expect(parseFreeSpec('{"entity":null}', ADMIN, 'דוח')).toBeNull();
    expect(parseFreeSpec('{"entity":"drop_tables","from":"2026-01-01","to":"2026-02-01"}', ADMIN, 'דוח')).toBeNull();
    expect(parseFreeSpec('not json', ADMIN, 'דוח')).toBeNull();
  });
  it('rent data stays admin-only: a branch manager gets null, never a report', () => {
    expect(parseFreeSpec('{"entity":"rent_payments","from":"2026-01-01","to":"2026-02-01"}', MANAGER, 'שכירות')).toBeNull();
    expect(parseFreeSpec('{"entity":"licenses_missing","types":["כיבוי אש שנתי"]}', MANAGER, 'חסר כיבוי אש שנתי').spec.entity).toBe('licenses_missing');
  });
  it('asks for dates when they are missing or reversed, and refuses pre-2020 ranges', () => {
    expect(parseFreeSpec('{"entity":"rent_payments","to":"2026-02-01"}', ADMIN, 'שכירות').clarify).toContain('טווח');
    expect(parseFreeSpec('{"entity":"rent_payments","from":"2026-03-01","to":"2026-01-01"}', ADMIN, 'שכירות').clarify).toContain('טווח');
    expect(parseFreeSpec('{"entity":"rent_payments","from":"2019-01-01","to":"2020-01-01"}', ADMIN, 'שכירות').clarify).toContain('2020');
  });
  it('defaults the range to all-time when another condition carries the request (e.g. handed-not-cleared)', () => {
    const r = parseFreeSpec('{"entity":"rent_payments","status":"Handed"}', ADMIN, "כמה צ'קים נמסרו ועוד לא נפרעו?");
    expect(r.spec.from).toBe('2020-01-01');
    expect(r.spec.to >= '2026-11-29').toBe(true);
    expect(r.spec.status).toBe('Handed');
  });
  it('every name and status must appear in the user words, exactly like the ready picker', () => {
    const ok = parseFreeSpec('{"entity":"rent_payments","from":"2026-01-01","to":"2026-03-01","branch":"גן השקמה","status":"Cleared"}', ADMIN, 'תשלומים שנפרעו בגן השקמה');
    expect(ok.spec).toMatchObject({ branch: 'גן השקמה', status: 'Cleared' });
    expect(parseFreeSpec('{"entity":"rent_payments","from":"2026-01-01","to":"2026-03-01","branch":"גן הדקל"}', ADMIN, 'תשלומים בגן השקמה').untraced).toBe(true);
    expect(parseFreeSpec('{"entity":"rent_payments","from":"2026-01-01","to":"2026-03-01","status":"Cleared"}', ADMIN, 'כל התשלומים').untraced).toBe(true);
  });
  it('licenses_missing takes up to 5 traced types; intersect only with two or more; unknown groupBy is null', () => {
    const one = parseFreeSpec('{"entity":"licenses_missing","types":["כיבוי אש שנתי"],"intersect":true}', ADMIN, 'מי חסר כיבוי אש שנתי');
    expect(one.spec).toMatchObject({ types: ['כיבוי אש שנתי'], intersect: false });
    const two = parseFreeSpec('{"entity":"licenses_missing","types":["כיבוי אש שנתי","חשמלאי מוסמך שנתי"],"intersect":true}', ADMIN, 'חסר גם כיבוי אש שנתי וגם חשמלאי מוסמך שנתי');
    expect(two.spec.intersect).toBe(true);
    expect(parseFreeSpec('{"entity":"licenses_missing","types":["סוג שלא נכתב"]}', ADMIN, 'מי חסר כיבוי אש').clarify).toContain('סוג');
    expect(parseFreeSpec('{"entity":"rent_payments","from":"2026-01-01","to":"2026-02-01","groupBy":"user; DROP"}', ADMIN, 'שכירות')).toBeNull();
  });
});

let mongoServer; let User; let Branch; let Authority; let RentPayment; let LicenseType; let License; let ask;
const tokenFor = async (role) => {
  const jwt = (await import('jsonwebtoken')).default;
  const u = await User.create({ name: `x-${Math.random().toString(36).slice(2)}`, email: `a-${Math.random().toString(36).slice(2)}@e.com`, password: 'Password123', role, aiEnabled: true });
  return { token: jwt.sign({ id: u._id }, process.env.JWT_SECRET, { algorithm: 'HS256' }), id: u._id };
};

beforeAll(async () => {
  process.env.NODE_ENV = 'test'; process.env.JWT_SECRET = 'test-secret';
  const downloadDir = path.resolve(process.cwd(), '.cache', 'mongodb-memory-server');
  process.env.MONGOMS_DOWNLOAD_DIR = downloadDir;
  mongoServer = await MongoMemoryServer.create({ binary: { version: '8.2.6', downloadDir } });
  await mongoose.connect(mongoServer.getUri());
  ({ default: User } = await import('../src/models/User.js'));
  ({ default: Branch } = await import('../src/models/Branch.js'));
  ({ default: Authority } = await import('../src/models/Authority.js'));
  ({ default: RentPayment } = await import('../src/models/RentPayment.js'));
  ({ default: LicenseType } = await import('../src/models/LicenseType.js'));
  ({ default: License } = await import('../src/models/License.js'));
  const { createAiRouter } = await import('../src/ai/aiRoutes.js');
  ask = vi.fn();
  global.__freeApp = express(); global.__freeApp.use(express.json()); global.__freeApp.use('/api/ai', createAiRouter({ client: { ask } }));
}, 600000);
afterAll(async () => { await mongoose.disconnect(); if (mongoServer) await mongoServer.stop(); });

describe('runFreeReport', () => {
  it('rent_payments: free date range grouped by branch, sums of rounded rows always add up', async () => {
    const a = await User.create({ name: 'adm', email: `adm-${Math.random()}@e.com`, password: 'Password123', role: 'Admin', aiEnabled: true });
    const b1 = await Branch.create({ adminId: a._id, name: 'גן א' });
    const b2 = await Branch.create({ adminId: a._id, name: 'גן ב' });
    const au = await Authority.create({ adminId: a._id, name: 'מועצה' });
    const pay = (branchId, branchName, dueDate, amount, status = 'Pending') => RentPayment.create({ adminId: a._id, agreementId: new mongoose.Types.ObjectId(), branchId, authorityId: au._id, branchName, authorityName: 'מועצה', dueDate: new Date(`${dueDate}T00:00:00Z`), amount, method: 'cheque', status });
    await pay(b1._id, 'גן א', '2026-03-05', 1000.4);
    await pay(b1._id, 'גן א', '2026-04-05', 2000.4);
    await pay(b2._id, 'גן ב', '2026-03-10', 500.2);
    await pay(b2._id, 'גן ב', '2026-06-01', 9999); // outside the range
    const spec = { entity: 'rent_payments', title: 't', from: '2026-03-01', to: '2026-05-31', groupBy: 'branch', metric: 'sum' };
    const r = await runFreeReport({ _id: a._id, role: 'Admin' }, spec, { runReport });
    expect(r.summary.total).toBe(3500); // 1000 + 2000 + 500 over rounded rows
    expect(r.rows.map((x) => [x.branch, x.amount])).toEqual([['גן א', 3000], ['גן ב', 500]]);
    expect(r.filters[0]).toContain('01.03.2026');
  });
  it('licenses_missing intersect: only branches missing EVERY requested type', async () => {
    const a = await User.create({ name: 'adm2', email: `adm2-${Math.random()}@e.com`, password: 'Password123', role: 'Admin', aiEnabled: true });
    const b1 = await Branch.create({ adminId: a._id, name: 'גן חסר חלק' });
    const b2 = await Branch.create({ adminId: a._id, name: 'גן חסר הכול' });
    const t1 = await LicenseType.create({ adminId: a._id, name: 'בודק חשמל 5 שנתי' });
    const t2 = await LicenseType.create({ adminId: a._id, name: 'חשמלאי מוסמך שנתי' });
    await License.create({ branchId: b1._id, licenseTypeId: t1._id, issueDate: new Date('2026-01-01'), expiryDate: new Date('2031-01-01'), createdBy: a._id });
    const spec = { entity: 'licenses_missing', title: 't', types: ['בודק חשמל 5 שנתי', 'חשמלאי מוסמך שנתי'], intersect: true };
    const r = await runFreeReport({ _id: a._id, role: 'Admin' }, spec, { runReport });
    expect(r.rows.length).toBe(1);
    expect(r.rows[0].branch).toBe('גן חסר הכול');
    expect(r.rows[0].missing).toContain('חשמלאי מוסמך שנתי');
    expect(r.rows[0].missing).toContain('בודק חשמל 5 שנתי');
    expect(r.note).toContain('כל 2');
  });
});

describe('POST /api/ai/reports/ask free-form fallback', () => {
  it('a request no ready report matches goes to the free-form plan and returns a generic card', async () => {
    const { token, id } = await tokenFor('Admin');
    const b = await Branch.create({ adminId: id, name: 'גן ראשי' });
    const au = await Authority.create({ adminId: id, name: 'עירייה' });
    await RentPayment.create({ adminId: id, agreementId: new mongoose.Types.ObjectId(), branchId: b._id, authorityId: au._id, branchName: 'גן ראשי', authorityName: 'עירייה', dueDate: new Date('2026-02-10T00:00:00Z'), amount: 750, method: 'transfer', status: 'Cleared' });
    ask.mockReset();
    ask.mockResolvedValueOnce({ text: '{"report": null}', costUsd: 0.0005 })
       .mockResolvedValueOnce({ text: '{"entity":"rent_payments","from":"2026-02-01","to":"2026-02-28","title":"שכירות פברואר 2026"}', costUsd: 0.0006 });
    const r = await request(global.__freeApp).post('/api/ai/reports/ask').set('Authorization', `Bearer ${token}`).send({ prompt: 'כמה שילמנו בפברואר' }).expect(200);
    expect(r.body.report).toBe('free');
    expect(r.body.count).toBe(1);
    expect(r.body.rows[0]).toMatchObject({ branch: 'גן ראשי', amount: 750, method: 'העברה', status: 'נפרע' });
    expect(r.body.costUsd).toBeCloseTo(0.0011, 5);
  });
  it('a clarify question from the model comes back as the assistant message, no second report', async () => {
    const { token } = await tokenFor('Admin');
    ask.mockReset();
    ask.mockResolvedValueOnce({ text: '{"report": null}', costUsd: 0 })
       .mockResolvedValueOnce({ text: '{"clarify":"לאיזה טווח תאריכים?"}', costUsd: 0 });
    const r = await request(global.__freeApp).post('/api/ai/reports/ask').set('Authorization', `Bearer ${token}`).send({ prompt: 'דוח שכירות' }).expect(200);
    expect(r.body).toMatchObject({ report: null, message: 'לאיזה טווח תאריכים?' });
  });
  it('a branch manager asking for free-form rent data gets no report at all', async () => {
    const { token } = await tokenFor('Manager');
    ask.mockReset();
    ask.mockResolvedValueOnce({ text: '{"report": null}', costUsd: 0 })
       .mockResolvedValueOnce({ text: '{"entity":"rent_payments","from":"2026-01-01","to":"2026-12-31"}', costUsd: 0 });
    const r = await request(global.__freeApp).post('/api/ai/reports/ask').set('Authorization', `Bearer ${token}`).send({ prompt: 'כמה שכירות שילמנו השנה' }).expect(200);
    expect(r.body.report).toBeNull();
    expect(r.body.message).toContain('לא מצאתי דוח מתאים');
  });
});
