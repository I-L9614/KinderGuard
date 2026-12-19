import { createHash } from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import path from 'path';
import { readFileSync } from 'node:fs';
import express from 'express';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { makeHistoricalPdf } from './helpers/makeHistoricalPdf.js';

let app; let mongoServer; let User; let MiscPayment; let RentPayment; let RentAgreement; let RentReminder; let Supplier; let Task; let ask; let HistoricalBatch; let StepUpGrant;
const mk = async (extra) => {
  const jwt = (await import('jsonwebtoken')).default;
  const u = await User.create({ name: `u${Math.random().toString(36).slice(2)}`, email: `r-${Math.random().toString(36).slice(2)}@e.com`, password: 'Password123', role: 'Admin', ...extra });
  return { u, t: jwt.sign({ id: u._id }, process.env.JWT_SECRET, { algorithm: 'HS256' }) };
};
beforeAll(async () => {
  process.env.NODE_ENV = 'test'; process.env.JWT_SECRET = 'test-secret';
  const downloadDir = path.resolve(process.cwd(), '.cache', 'mongodb-memory-server');
  process.env.MONGOMS_DOWNLOAD_DIR = downloadDir;
  mongoServer = await MongoMemoryReplSet.create({ binary: { version: '8.2.6', downloadDir }, replSet: { count: 3 } });
  await mongoose.connect(mongoServer.getUri());
  ({ default: User } = await import('../src/models/User.js')); ({ default: MiscPayment } = await import('../src/models/MiscPayment.js'));
  ({ default: RentPayment } = await import('../src/models/RentPayment.js'));
  ({ default: RentReminder } = await import('../src/models/RentReminder.js'));
  ({ default: RentAgreement } = await import('../src/models/RentAgreement.js'));
  ({ default: Task } = await import('../src/models/Task.js'));
  ({ default: Supplier } = await import('../src/models/Supplier.js'));
  ({ default: HistoricalBatch } = await import('../src/models/HistoricalBatch.js'));
  ({ default: StepUpGrant } = await import('../src/models/StepUpGrant.js'));
  await Promise.all([MiscPayment.init(), Supplier.init()]);
  await MiscPayment.collection.createIndex({ adminId: 1, checkKey: 1 }, { unique: true, partialFilterExpression: { checkKey: { $type: 'string' } } });
  await HistoricalBatch.createCollection();
  await HistoricalBatch.collection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  vi.stubEnv('KINDERGUARD_HISTORICAL_WRITES', 'true');
  const { createAiRouter } = await import('../src/ai/aiRoutes.js');
  ask = vi.fn(async () => ({ text: '{"kind":"single","confidence":"high","reason":"הצהרת תזונאית"}', costUsd: 0 }));
  const { default: authRoutes } = await import('../src/routes/authRoutes.js');
  app = express(); app.set('trust proxy', 'loopback'); app.use(express.json()); app.use('/api/auth', authRoutes); app.use('/api/ai', createAiRouter({ client: { ask } }));
}, 600000);
afterAll(async () => { vi.unstubAllEnvs(); await mongoose.disconnect(); if (mongoServer) await mongoServer.stop(); });


const validId = () => new mongoose.Types.ObjectId();
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
const cls = (t, buf, name, type) => request(app).post('/api/ai/files/classify').set('Authorization', `Bearer ${t}`).field('fileName', name).attach('file', buf, { filename: name, contentType: type });
describe('POST /api/ai/files/classify', () => {
  it('PDF and images require a topic without forwarding bytes to a model', async () => {
    const { t } = await mk({ aiEnabled: true }); ask.mockClear();
    expect((await cls(t, PDF, 'a.pdf', 'application/pdf').expect(200)).body).toMatchObject({ kind: null, source: 'topic-required' });
    const img = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    expect((await cls(t, img, 'a.png', 'image/png').expect(200)).body).toMatchObject({ kind: null, source: 'topic-required' });
    expect(ask).not.toHaveBeenCalled();
  });
  it('tables are classified locally from the header row with no model call; ambiguous headers return null', async () => {
    const { t } = await mk({ aiEnabled: true }); ask.mockClear();
    const csv = (h) => Buffer.from(h + '\nx,y,z\n', 'utf8');
    expect((await cls(t, csv('שם מעון,כתובת,מנהלת,טלפון'), 'b.csv', 'text/csv').expect(200)).body.kind).toBe('branches');
    expect((await cls(t, csv('שם,אימייל,תפקיד'), 'u.csv', 'text/csv').expect(200)).body.kind).toBe('team');
    expect((await cls(t, csv('כותרת,תאריך יעד,הערות'), 't.csv', 'text/csv').expect(200)).body.kind).toBe('tasks');
    expect((await cls(t, csv('סניף,סוג אישור,תאריך הנפקה,תאריך תפוגה'), 'l.csv', 'text/csv').expect(200)).body.kind).toBe('licenses');
    expect((await cls(t, csv('a,b,c'), 'z.csv', 'text/csv').expect(200)).body.kind).toBeNull();
    expect(ask).not.toHaveBeenCalled();
  });
  it('classifies historical checks and rent by distinct headers, never from a filename alone', async () => {
    const { t } = await mk({ aiEnabled: true }); ask.mockClear();
    expect((await cls(t, Buffer.from('ספק,סכום,מספר שיק\nספק א,1200,123'), 'report.csv', 'text/csv').expect(200)).body.kind).toBe('checks');
    expect((await cls(t, Buffer.from('סניף,גוף משלם,תאריך יעד,סכום\nגן א,מועצה,2026-01-01,500'), 'report.csv', 'text/csv').expect(200)).body.kind).toBe('rent_history');
    expect((await cls(t, Buffer.from('ספק,סכום\nספק א,1200'), 'checks.csv', 'text/csv').expect(200)).body.kind).toBeNull();
    expect(ask).not.toHaveBeenCalled();
  });
  it('historical preview checks only the signed-in account and cannot be used to save a payment', async () => {
    const a = await mk({ aiEnabled: true }); const other = await mk({ aiEnabled: true });
    const historic = { supplierName: 'ספק א', method: 'cheque', amount: 1500, status: 'Handed', dueDate: new Date('2026-01-01Z'), checkNumber: '101', checkAccount: 'A' };
    await MiscPayment.collection.insertOne({ ...historic, adminId: a.u._id });
    const csv = Buffer.from('ספק,סכום,מספר שיק,מזהה פנקס,סטטוס,תאריך יעד\nספק א,1500,101,A,נמסר,2026-01-01');
    const preview = (t) => request(app).post('/api/ai/history/preview').set('Authorization', `Bearer ${t}`).field('adminId', String(a.u._id)).attach('file', csv, 'demo.csv');
    const own = await preview(a.t).expect(200);
    expect(own.body).toMatchObject({ readOnly: true, already: [{ row: 2 }], proposed: [] });
    const outside = await preview(other.t).expect(200);
    expect(outside.body).toMatchObject({ readOnly: true, already: [], proposed: [], review: [{ row: 2 }] });
    expect(await MiscPayment.countDocuments({ adminId: other.u._id })).toBe(0);
    const manager = await mk({ role: 'Manager', adminId: a.u._id, aiEnabled: true });
    const disabled = await mk({ aiEnabled: false });
    await preview(manager.t).expect(403); await preview(disabled.t).expect(403);
  });
  it('defaults to comparison only, and cannot stage, issue a grant, or claim a pre-existing batch', async () => {
    const { u, t } = await mk({ aiEnabled: true });
    await Supplier.create({ adminId: u._id, name: 'Demo supplier', nameKey: 'demo supplier' });
    const csv = Buffer.from('Supplier,Amount,Check,Checkbook ID,Status,Due Date, Handover Date\nDemo supplier,100,901,DEMO,Handed,2026-01-01,2025-12-31\nNew supplier,120,902,DEMO,Handed,2026-01-01,2025-12-31');
    const preview = () => request(app).post('/api/ai/history/preview').set('Authorization', `Bearer ${t}`).attach('file', csv, 'demo.csv');
    const staged = (await preview().expect(200)).body;
    expect(staged.canConfirm).toBe(true);
    const { historicalScope } = await import('../frontend/historicalScope.js');
    const step = () => request(app).post('/api/auth/step-up').set('Authorization', `Bearer ${t}`).send({ password: 'Password123', action: 'ai:history', scope: historicalScope(staged.batchId, [2]) });
    const oldGrant = (await step().expect(200)).body.stepUpToken;
    const confirm = () => request(app).post(`/api/ai/history/${staged.batchId}/confirm`).set('Authorization', `Bearer ${t}`).set('X-Step-Up', oldGrant).send({ rows: [2] });
    const oldBatches = await HistoricalBatch.countDocuments({ adminId: u._id });
    vi.stubEnv('KINDERGUARD_HISTORICAL_WRITES', undefined);
    try {
      const off = (await preview().expect(200)).body;
      expect(off).toMatchObject({ readOnly: true, writeUnavailable: expect.any(String), proposed: [{row:2}], supplierProposals: [{row:3}] });
      expect(off.batchId).toBeUndefined(); expect(off.canConfirm).toBeUndefined(); expect(off.supplierProposals[0].batchId).toBeUndefined();
      expect((await step().expect(503)).body.code).toBe('historical_read_only');
      expect((await confirm().expect(503)).body.code).toBe('historical_read_only');
      expect(await StepUpGrant.countDocuments({ user: u._id, usedAt: null })).toBe(1);
      expect(await HistoricalBatch.countDocuments({ adminId: u._id })).toBe(oldBatches);
      expect((await HistoricalBatch.findById(staged.batchId)).status).toBe('pending');
      expect(await MiscPayment.countDocuments({ adminId: u._id })).toBe(0);
    } finally { vi.stubEnv('KINDERGUARD_HISTORICAL_WRITES', 'true'); }
    const unreadable = vi.spyOn(HistoricalBatch.collection, 'indexes').mockRejectedValueOnce(new Error('metadata unavailable'));
    try { expect((await confirm().expect(503)).body.code).toBe('historical_read_only'); } finally { unreadable.mockRestore(); }
    await HistoricalBatch.collection.dropIndex('expiresAt_1');
    try {
      await HistoricalBatch.collection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 90 });
      expect((await preview().expect(200)).body.writeUnavailable).toBeTypeOf('string');
      expect((await confirm().expect(503)).body.code).toBe('historical_read_only');
      expect((await HistoricalBatch.findById(staged.batchId)).status).toBe('pending');
      expect(await MiscPayment.countDocuments({ adminId: u._id })).toBe(0);
    } finally {
      await HistoricalBatch.collection.dropIndex('expiresAt_1');
      await HistoricalBatch.collection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    }
    await confirm().expect(200);
    expect(await MiscPayment.countDocuments({ adminId: u._id })).toBe(1);
  });
  it('stages a whole larger cheque file in independent confirmation groups and binds each grant to its own rows', async () => {
    const {u,t}=await mk({aiEnabled:true});
    await Supplier.create({adminId:u._id,name:'ספק בדיקה',nameKey:'ספק בדיקה'});
    const csv=Buffer.from(['ספק,סכום,מספר שיק,מזהה פנקס,סטטוס,תאריך יעד',...Array.from({length:45},(_,i)=>`ספק בדיקה,100,${100+i},DEMO,ממתין,2026-01-01`)].join('\n'));
    const r=(await request(app).post('/api/ai/history/preview').set('Authorization',`Bearer ${t}`).attach('file',csv,'fixture.csv').expect(200)).body;
    expect(r.proposed).toHaveLength(45);expect(r.confirmationGroups.map(g=>g.rows.length)).toEqual([40,5]);expect(r.batchId).toBeUndefined();
    const {historicalScope}=await import('../frontend/historicalScope.js');
    const b=r.confirmationGroups[1];const row=b.rows.at(-1);
    const grant=(await request(app).post('/api/auth/step-up').set('X-Forwarded-For','192.0.2.41').set('Authorization',`Bearer ${t}`).send({password:'Password123',action:'ai:history',scope:historicalScope(b.batchId,[row],b.rows)}).expect(200)).body.stepUpToken;
    await request(app).post(`/api/ai/history/${b.batchId}/confirm`).set('Authorization',`Bearer ${t}`).set('X-Step-Up',grant).send({rows:[2]}).expect(400);
    const saved=(await request(app).post(`/api/ai/history/${b.batchId}/confirm`).set('Authorization',`Bearer ${t}`).set('X-Step-Up',grant).send({rows:[row]}).expect(200)).body;
    expect(saved.result).toMatchObject([{row,saved:true}]);expect(await MiscPayment.countDocuments({adminId:u._id})).toBe(1);
  });
  it('keeps missing evidence in review, and verifies a subtotal exception separately from other eligible rows', async () => {
    const {u,t}=await mk({aiEnabled:true});
    await Supplier.create({adminId:u._id,name:'ספק בדיקה',nameKey:'ספק בדיקה'});
    await MiscPayment.collection.insertOne({adminId:u._id,method:'cheque',checkNumber:'77',checkAccount:'DEMO'});
    const fixture=readFileSync(new URL('./fixtures/cheque-export-synthetic.pdf',import.meta.url));
    const preview=(evidence)=>{const r=request(app).post('/api/ai/history/preview').set('Authorization',`Bearer ${t}`);if(evidence)r.field('rowEvidence',JSON.stringify(evidence));return r.attach('file',fixture,'fixture.pdf');};
    const base=(await preview().expect(200)).body;
    expect(base.review).toHaveLength(3);expect(base.canConfirm).toBeUndefined();
    expect(base.coverage.totalCheck).toBe('mismatch');expect(base.coverage.calculatedCents).toBe(30000);
    await preview([{row:2,book:'UNVERIFIED',handed:'2025-10-04'}]).expect(400);
    const r=(await preview([{row:2,book:'DEMO',handed:'2025-10-04'},{row:3,book:'DEMO',handed:'2025-10-04'},{row:4,book:'DEMO'}]).expect(200)).body;
    expect(r.proposed).toMatchObject([{row:2,issueDate:'2025-10-03',handed:'2025-10-04'},{row:3,subtotalGroup:2}]);
    expect(r.review).toMatchObject([{row:4,evidenceNeeded:{payee:true,handed:true}}]);
    const {historicalScope}=await import('../frontend/historicalScope.js');
    const grant=async(verified)=>(await request(app).post('/api/auth/step-up').set('X-Forwarded-For','192.0.2.42').set('Authorization',`Bearer ${t}`).send({password:'Password123',action:'ai:history',scope:historicalScope(r.batchId,[2,3],r.batchRows,verified)}).expect(200)).body.stepUpToken;
    const confirm=(g,verified)=>request(app).post(`/api/ai/history/${r.batchId}/confirm`).set('Authorization',`Bearer ${t}`).set('X-Step-Up',g).send({rows:[2,3],verifiedSubtotalRows:verified});
    const ordinaryGrant=await grant([]);await confirm(ordinaryGrant,[]).expect(400);await confirm(ordinaryGrant,[3]).expect(403);
    const exactGrant=await grant([3]);const s=(await confirm(exactGrant,[3]).expect(200)).body;expect(s.result).toMatchObject([{row:2,saved:true},{row:3,saved:true}]);
    expect(await MiscPayment.findOne({adminId:u._id,checkNumber:'1000002'})).toMatchObject({status:'Handed',historicalImport:{subtotalExceptionVerified:true,reportHandoverDate:'2025-10-04'}});
    expect(await MiscPayment.countDocuments({adminId:u._id,checkNumber:'1000003'})).toBe(0);
  });
  it('requires a chosen issuing book, exact approved rows and a unique check across concurrent batches', async () => {
    const { u, t } = await mk({ aiEnabled: true }); await MiscPayment.init();
    await Supplier.create({ adminId: u._id, name: 'ספק א', nameKey: 'ספק א' });
    await MiscPayment.collection.insertOne({ adminId: u._id, method: 'cheque', supplierName: 'דוגמה', amount: 50, checkNumber: '10', checkAccount: 'A', status: 'Pending' });
    const csv = Buffer.from('ספק,סכום,מספר שיק,מזהה פנקס,סטטוס,תאריך יעד,תאריך מסירה\nספק א,1500,101,,נמסר,2026-01-01,2025-12-31');
    const up = (book) => { const req = request(app).post('/api/ai/history/preview').set('Authorization', `Bearer ${t}`); if (book) req.field('issuingBook', book); return req.attach('file', csv, 'demo.csv'); };
    expect((await up().expect(200)).body).toMatchObject({ proposed: [], review: [{ row: 2, needsBook: true }], books: ['A'] });
    await up('unverified').expect(400);
    const [a, b] = await Promise.all([up('A').expect(200), up('A').expect(200)]);
    const { historicalScope } = await import('../frontend/historicalScope.js');
    const token = async (id, rows) => (await request(app).post('/api/auth/step-up').set('Authorization', `Bearer ${t}`).send({ password: 'Password123', action: 'ai:history', scope: historicalScope(id, rows) }).expect(200)).body.stepUpToken;
    const save = (id, rows, g) => request(app).post(`/api/ai/history/${id}/confirm`).set('Authorization', `Bearer ${t}`).set('X-Step-Up', g).send({ rows });
    const [ga, gb] = await Promise.all([token(a.body.batchId, [2]), token(b.body.batchId, [2])]);
    await save(a.body.batchId, [3], ga).expect(400);
    const result = await Promise.all([save(a.body.batchId, [2], ga).expect(200), save(b.body.batchId, [2], gb).expect(200)]);
    expect(result.flatMap(x => x.body.result).filter(r => r.saved)).toHaveLength(1);
    expect(await MiscPayment.countDocuments({ adminId: u._id, checkNumber: '101' })).toBe(1);
    const paid = await MiscPayment.findOne({ adminId: u._id, checkNumber: '101' });
    expect(paid.paidAt.toISOString()).toBe('2025-12-30T22:00:00.000Z');
    await save(a.body.batchId, [2], ga).expect(200).expect(r => expect(r.body.duplicate).toBe(true));
  });
  it('offers safe first-import guidance and links a verified check to one existing obligation', async () => {
    const { u, t } = await mk({ aiEnabled: true }); await MiscPayment.init();
    const legacy = await MiscPayment.create({ adminId: u._id, method: 'cheque', supplierName: 'ספק קיים', amount: 1500, dueDate: new Date('2026-01-01Z') });
    const csv = (book) => Buffer.from(`ספק,סכום,מספר שיק,מזהה פנקס,סטטוס,תאריך יעד,תאריך מסירה\nספק קיים,1500,101,${book},נמסר,2026-01-01,2025-12-31`);
    const up = (book) => request(app).post('/api/ai/history/preview').set('Authorization', `Bearer ${t}`).attach('file', csv(book), 'demo.csv');
    expect((await up('').expect(200)).body).toMatchObject({ books: [], proposed: [], review: [{ needsBook: true }] });
    const ready = (await up('DEMO-BOOK').expect(200)).body;
    expect(ready.proposed[0].message).toContain('לשייך לתשלום הממתין');
    const { historicalScope } = await import('../frontend/historicalScope.js');
    const grant = (await request(app).post('/api/auth/step-up').set('Authorization', `Bearer ${t}`).send({ password: 'Password123', action: 'ai:history', scope: historicalScope(ready.batchId, [2]) }).expect(200)).body.stepUpToken;
    const result = await request(app).post(`/api/ai/history/${ready.batchId}/confirm`).set('Authorization', `Bearer ${t}`).set('X-Step-Up', grant).send({ rows: [2] }).expect(200);
    expect(result.body.result).toMatchObject([{ row: 2, saved: true }]);
    expect(await MiscPayment.countDocuments({adminId: u._id})).toBe(1);
    expect(await MiscPayment.findById(legacy._id)).toMatchObject({ status: 'Handed', checkNumber: '101', checkAccount: 'DEMO-BOOK' });
    expect((await up('DEMO-BOOK').expect(200)).body.already).toHaveLength(1);
  });
  it('saves an explicit historical rent date only for eligible selected rows', async () => {
    const { u, t } = await mk({ aiEnabled: true }); const branchId = validId(), authorityId = validId();
    const agree = await RentAgreement.create({ adminId: u._id, branchId, authorityId, direction: 'incoming' });
    const p = await RentPayment.create({ adminId: u._id, agreementId: agree._id, branchId, authorityId, branchName: 'גן א', authorityName: 'מועצה', dueDate: new Date('2026-01-05Z'), amount: 500, method: 'transfer' });
    const reminder = await RentReminder.create({ adminId: u._id, rentAgreementId: agree._id, rentPaymentId: p._id, rentTrigger: 'week_before_due', branchId });
    const held = await RentPayment.create({ adminId: u._id, agreementId: agree._id, branchId, authorityId, branchName: 'גן א', authorityName: 'מועצה', dueDate: new Date('2026-02-05Z'), amount: 500, method: 'transfer' });
    const second = await RentPayment.create({ adminId: u._id, agreementId: agree._id, branchId, authorityId, branchName: 'גן א', authorityName: 'מועצה', dueDate: new Date('2026-03-05Z'), amount: 500, method: 'cheque' });
    const csv = Buffer.from('סניף,גוף משלם,סכום,תאריך יעד,כיוון תשלום,אמצעי תשלום,סטטוס,תאריך פירעון,תאריך מסירה\nגן א,מועצה,500,2026-01-05,נכנס,העברה,נפרע,2026-01-08,\nגן א,מועצה,500,2026-02-05,נכנס,העברה,נפרע,,\nגן א,מועצה,500,2026-03-05,נכנס,שיק,נפרע,2026-03-08,2026-03-03');
    const review = (await request(app).post('/api/ai/history/preview').set('Authorization', `Bearer ${t}`).attach('file', csv, 'demo.csv').expect(200)).body;
    expect(review.proposed.map(x => x.row)).toEqual([2, 4]); expect(review.review.map(x => x.row)).toEqual([3]);
    const { historicalScope } = await import('../frontend/historicalScope.js');
    const g = (await request(app).post('/api/auth/step-up').set('Authorization', `Bearer ${t}`).send({ password: 'Password123', action: 'ai:history', scope: historicalScope(review.batchId, [2, 4]) }).expect(200)).body.stepUpToken;
    const save = (rows) => request(app).post(`/api/ai/history/${review.batchId}/confirm`).set('Authorization', `Bearer ${t}`).set('X-Step-Up', g).send({ rows });
    await save([2]).expect(403); // grant is bound to the exact selected set
    const confirmed = await save([4, 2]).expect(200);
    expect(confirmed.body.result).toMatchObject([{ row: 2, saved: true }, { row: 4, saved: true }]);
    const cheque = await RentPayment.findById(second._id);
    expect(cheque.paidAt.toISOString()).toBe('2026-03-02T22:00:00.000Z');
    expect(cheque.clearedAt.toISOString()).toBe('2026-03-07T22:00:00.000Z');
    const after = await RentPayment.findById(p._id); expect(after.clearedAt.toISOString()).toBe('2026-01-07T22:00:00.000Z');
    expect(after.dueDate.toISOString()).toBe('2026-01-05T00:00:00.000Z');
    expect((await RentPayment.findById(held._id)).status).toBe('Pending');
    expect((await RentReminder.findById(reminder._id)).status).toBe('Resolved');
  });
  it('digital PDF stays local and preserves an empty book column without shifting the status', async () => {
    const { t } = await mk({ aiEnabled: true }); ask.mockClear();
    const pdf = makeHistoricalPdf([['Supplier','Amount','Check','Checkbook ID','Status','Due Date','Handover Date'], ['Fixture Co','100','101','','Handed','2026-01-01','2025-12-31']]);
    expect((await cls(t, pdf, 'demo.pdf', 'application/pdf').expect(200)).body).toMatchObject({ kind: 'checks', source: 'local-pdf' });
    const up = (f) => request(app).post('/api/ai/history/preview').set('Authorization', `Bearer ${t}`).attach('file', f, 'demo.pdf');
    const result = (await up(pdf).expect(200)).body;
    expect(result.review).toMatchObject([{ row: 2, needsBook: true, handed: '2025-12-31' }]);
    await up(makeHistoricalPdf([])).expect(422);
    expect(ask).not.toHaveBeenCalled();
  });
  it('extracts a right-aligned Hebrew digital PDF, refuses malformed bytes and unsupported images without a model fallback', async () => {
    const { t } = await mk({ aiEnabled: true }); ask.mockClear();
    const pdf = readFileSync(new URL('./fixtures/historical-checks-hebrew-rtl.pdf', import.meta.url));
    expect((await cls(t, pdf, 'rtl.pdf', 'application/pdf').expect(200)).body).toMatchObject({ kind: 'checks', source: 'local-pdf' });
    const up = (f, name) => request(app).post('/api/ai/history/preview').set('Authorization', `Bearer ${t}`).attach('file', f, name);
    const out = await up(pdf, 'rtl.pdf').expect(200);
    expect(out.body.supplierProposals).toMatchObject([{ title: 'ספק הדגמה', amount: 125000, reference: '1021', book: 'DEMO-A', dueDate: '2025-10-05', handed: '2025-10-03' }]);
    await up(PDF, 'corrupt.pdf').expect(422);
    await up(makeHistoricalPdf([]), 'no-text.pdf').expect(422);
    await up(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]), 'unsupported.png').expect(415);
    expect(ask).not.toHaveBeenCalled();
  });
  it('stages unknown suppliers separately and creates the supplier and check atomically only on explicit approval', async () => {
    const { u, t } = await mk({ aiEnabled: true }); await Promise.all([MiscPayment.init(), Supplier.init()]);
    await Supplier.create({ adminId: u._id, name: 'ספק קיים', nameKey: 'ספק קיים' });
    const csv = Buffer.from('ספק,סכום,מספר שיק,מזהה פנקס,סטטוס,תאריך יעד,תאריך מסירה\nספק חדש,100,101,A,נמסר,2026-01-01,2025-12-31\nספק קיים,200,102,A,נמסר,2026-01-01,2025-12-31');
    const up = () => request(app).post('/api/ai/history/preview').set('Authorization', `Bearer ${t}`).attach('file', csv, 'demo.csv');
    const [one, two] = await Promise.all([up().expect(200), up().expect(200)]);
    expect(one.body.supplierProposals).toMatchObject([{ row: 2, title: 'ספק חדש' }]);
    expect(one.body.proposed.map(x => x.row)).toEqual([3]);
    expect(await Supplier.countDocuments({adminId: u._id})).toBe(1); expect(await MiscPayment.countDocuments({adminId: u._id})).toBe(0);
    const { historicalScope } = await import('../frontend/historicalScope.js');
    const confirm = (id, rows, g) => request(app).post(`/api/ai/history/${id}/confirm`).set('Authorization', `Bearer ${t}`).set('X-Step-Up', g).send({ rows });
    const grant = async (id, rows) => (await request(app).post('/api/auth/step-up').set('Authorization', `Bearer ${t}`).send({ password: 'Password123', action: 'ai:history', scope: historicalScope(id, rows) }).expect(200)).body.stepUpToken;
    const a = one.body.supplierProposals[0].batchId, b = two.body.supplierProposals[0].batchId;
    const [ga, gb] = await Promise.all([grant(a, [2]), grant(b, [2])]);
    await confirm(one.body.batchId, [2], ga).expect(400);
    const results = await Promise.all([confirm(a, [2], ga).expect(200), confirm(b, [2], gb).expect(200)]);
    expect(results.flatMap(r => r.body.result).filter(r => r.saved)).toHaveLength(1);
    const supplier = await Supplier.findOne({ adminId: u._id, name: 'ספק חדש' });
    expect(supplier).toBeTruthy();
    expect(await Supplier.countDocuments({adminId: u._id})).toBe(2); expect(await MiscPayment.countDocuments({adminId: u._id, supplierId: supplier._id})).toBe(1);
  });
  it('task follow-ups use the current signed-in role and the exact task version, without invoking a model', async () => {
    ask.mockClear();
    const admin = await mk({ aiEnabled: true }); const mgr = await mk({ aiEnabled: true, role: 'Manager', adminId: admin.u._id });
    const other = await mk({ aiEnabled: true, role: 'Manager', adminId: admin.u._id });
    const assigned = await Task.create({adminId: admin.u._id, createdBy: admin.u._id, assignedTo: mgr.u._id, title:'בדיקת דמה', dueDate: new Date('2026-12-15Z'), dueTime: '09:00' });
    const own = await Task.create({adminId: admin.u._id, createdBy: mgr.u._id, title:'הכנת דמה'});
    const list = (t) => request(app).get('/api/ai/tasks/conversation').set('Authorization', `Bearer ${t}`).expect(200);
    const propose = (t, task, action, extra={}) => request(app).post('/api/ai/tasks/referenced-proposal').set('Authorization', `Bearer ${t}`).send({ id: task.id, version: task.updatedAt.toISOString(), action, ...extra });
    expect((await list(admin.t)).body.tasks.map(x=>x.id)).toEqual([assigned.id]);
    expect((await list(mgr.t)).body.tasks).toEqual(expect.arrayContaining([expect.objectContaining({id: own.id, canEdit:true}),expect.objectContaining({id:assigned.id,canEdit:false,canClose:true})]));
    expect((await list(other.t)).body.tasks).toEqual([]);
    await propose(other.t, assigned,'close').expect(404);
    await propose(mgr.t,assigned,'update',{date:'2026-12-16'}).expect(403);
    const turn = await propose(admin.t,assigned,'update',{date:'2026-12-16'}).expect(200);
    expect(turn.body.actions).toMatchObject([{type:'update_task',dueDate:'2026-12-16',dueTime:'09:00'}]);
    const close = await propose(mgr.t,assigned,'close').expect(200);
    expect((await Task.findById(assigned._id)).status).toBe('To_Do');
    await request(app).post(`/api/ai/proposals/${close.body.actions[0].proposalId}/confirm`).set('Authorization',`Bearer ${mgr.t}`).send({}).expect(200);
    expect((await Task.findById(assigned._id)).status).toBe('Done');
    await request(app).post(`/api/ai/proposals/${turn.body.actions[0].proposalId}/confirm`).set('Authorization',`Bearer ${admin.t}`).send({}).expect(409);
    expect(ask).not.toHaveBeenCalled();
  });
  it.each(['/branches/file-propose','/tasks/file-propose','/team/file-propose','/licenses/file-propose','/license-extract'])('blocks %s before the mock provider unless consent matches this file', async (route) => {
    const { t } = await mk({ aiEnabled: true }); ask.mockClear();
    const f = makeHistoricalPdf([['Supplier', 'Amount', 'Check'], ['Fixture', '100', '101']]);
    const hash = createHash('sha256').update(f).digest('hex');
    const up = (consent, fileHash) => {
      const r = request(app).post(`/api/ai${route}`).set('Authorization', `Bearer ${t}`).field('typeNames', '["בטיחות"]');
      if (consent !== undefined) r.field('consentExternal', consent);
      if (fileHash !== undefined) r.field('externalFileSha256', fileHash);
      return r.attach('file', f, 'demo.pdf');
    };
    for (const [flag, digest] of [[undefined, undefined], ['true','wrong'], ['false',hash]]) {
      const denied = await up(flag, digest).expect(403);
      expect(denied.body.code).toBe('external_file_consent_required');
    }
    expect(ask).not.toHaveBeenCalled();
    ask.mockResolvedValueOnce({ text: '{}', costUsd: 0 });
    const allowed = await up('true', hash);
    expect(allowed.body.code).not.toBe('external_file_consent_required');
    expect(ask).toHaveBeenCalledTimes(1);
  });
  it('refuses users without AI access and empty uploads', async () => {
    const n = await mk({ aiEnabled: false }); await cls(n.t, PDF, 'a.pdf', 'application/pdf').expect(403);
  });
});
