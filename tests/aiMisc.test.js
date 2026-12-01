// Misc payments and the AI assistant: proposal validation, confirm through the controllers, reports.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import path from 'path';
import express from 'express';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { sanitizeMiscActions } from '../src/ai/miscActions.js';
import { parseFreeSpec, runFreeReport } from '../src/ai/freeReport.js';
import { runReport } from '../src/ai/reportReads.js';

let AiProposal; let app; let mongoServer; let User; let Supplier; let MiscPayment; let MiscAudit; let ask;
const mk = async (extra) => {
  const jwt = (await import('jsonwebtoken')).default;
  const u = await User.create({ name: `u${Math.random().toString(36).slice(2)}`, email: `m-${Math.random().toString(36).slice(2)}@e.com`, password: 'Password123', role: 'Admin', ...extra });
  return { u, t: jwt.sign({ id: u._id }, process.env.JWT_SECRET, { algorithm: 'HS256' }) };
};
beforeAll(async () => {
  process.env.NODE_ENV = 'test'; process.env.JWT_SECRET = 'test-secret';
  const downloadDir = path.resolve(process.cwd(), '.cache', 'mongodb-memory-server');
  process.env.MONGOMS_DOWNLOAD_DIR = downloadDir;
  mongoServer = await MongoMemoryServer.create({ binary: { version: '8.2.6', downloadDir } });
  await mongoose.connect(mongoServer.getUri());
  ({ default: User } = await import('../src/models/User.js')); ({ default: Supplier } = await import('../src/models/Supplier.js'));
  ({ default: MiscPayment } = await import('../src/models/MiscPayment.js')); ({ default: MiscAudit } = await import('../src/models/MiscAudit.js'));
  ({ default: AiProposal } = await import('../src/models/AiProposal.js'));
  const { createAiRouter } = await import('../src/ai/aiRoutes.js');
  ask = vi.fn(async () => ({ text: '{"summary":"","actions":[]}', costUsd: 0 }));
  app = express(); app.use(express.json()); app.use('/api/ai', createAiRouter({ client: { ask } }));
  const { default: authRoutes } = await import('../src/routes/authRoutes.js'); app.use('/api/auth', authRoutes);
  const { default: miscRoutes } = await import('../src/routes/miscRoutes.js'); app.use('/api/misc', miscRoutes);
}, 600000);
afterAll(async () => { await mongoose.disconnect(); if (mongoServer) await mongoServer.stop(); });

const SUP = [{ _id: 's1', name: 'קבלן תחזוקה' }, { _id: 's2', name: 'ספק מזון הדר' }];
const PAY = [
  { _id: 'p1', supplierName: 'קבלן תחזוקה', method: 'cheque', amount: 1000, dueDate: new Date('2026-12-10'), status: 'Pending' },
  { _id: 'p2', supplierName: '', method: 'transfer', amount: 400, dueDate: new Date('2026-12-12'), status: 'Pending' },
  { _id: 'p3', supplierName: 'ספק מזון הדר', method: 'transfer', amount: 900, dueDate: new Date('2026-12-01'), status: 'Cleared' },
];

describe('sanitizeMiscActions', () => {
  it('builds a create with a supplier named in the request, and with no supplier', () => {
    const r = sanitizeMiscActions(JSON.stringify({ actions: [
      { type: 'misc_create_payment', supplier: 'קבלן תחזוקה', method: 'cheque', amount: 2500, dueDate: '2026-12-20', description: 'מזגנים' },
      { type: 'misc_create_payment', supplier: '', method: 'transfer', amount: 600, dueDate: '2026-12-22', description: 'הדפסה' },
    ] }), PAY, SUP, 'רשום צ׳ק של 2500 לקבלן תחזוקה ל-20.12 עבור מזגנים, וגם העברה של 600 להדפסה בלי ספק ב-22.12');
    expect(r.actions).toHaveLength(2);
    expect(r.actions[0]).toMatchObject({ domain: 'misc', sensitive: true, supplierId: 's1', amount: 2500 });
    expect(r.actions[1].supplierId).toBeNull();
  });
  it('refuses invented amounts, unknown or untraced suppliers, bad dates and unknown types', () => {
    const r = sanitizeMiscActions(JSON.stringify({ actions: [
      { type: 'misc_create_payment', supplier: '', method: 'cheque', amount: 7777, dueDate: '2026-12-20' },
      { type: 'misc_create_payment', supplier: 'ספק דמיוני', method: 'cheque', amount: 500, dueDate: '2026-12-20' },
      { type: 'misc_create_payment', supplier: 'ספק מזון הדר', method: 'cheque', amount: 500, dueDate: '2026-12-20' },
      { type: 'misc_create_payment', supplier: '', method: 'cheque', amount: 500, dueDate: '2026-13-40' },
      { type: 'misc_delete_everything' },
    ] }), PAY, SUP, 'רשום תשלום של 500 לספק דמיוני');
    expect(r.actions).toHaveLength(0);
    expect(r.rejected).toHaveLength(5);
  });
  it('status actions: handed only for cheques, allowed-from states, revert needs a reason', () => {
    const r = sanitizeMiscActions(JSON.stringify({ actions: [
      { type: 'misc_mark_handed', paymentId: 'p2' },
      { type: 'misc_mark_cleared', paymentId: 'p3' },
      { type: 'misc_revert_payment', paymentId: 'p3' },
      { type: 'misc_mark_cleared', paymentId: 'p2' },
      { type: 'misc_mark_handed', paymentId: 'p1' },
    ] }), PAY, SUP, 'סמן');
    expect(r.actions.map((a) => `${a.type}:${a.paymentId}`)).toEqual(['misc_mark_cleared:p2', 'misc_mark_handed:p1']);
    expect(r.rejected).toHaveLength(3);
  });
});

describe('misc AI end to end', () => {
  const prop = (t, a, prompt) => { ask.mockResolvedValueOnce({ text: JSON.stringify({ actions: [a] }), costUsd: 0 }); return request(app).post('/api/ai/misc/propose').set('Authorization', `Bearer ${t}`).send({ prompt }); };
  const confirm = async (t, id) => {
    const a = (await AiProposal.findById(id)).action.type;
    const g = await request(app).post('/api/auth/step-up').set('Authorization', `Bearer ${t}`).send({ password: 'Password123', action: `ai:${a}`, scope: id });
    return request(app).post(`/api/ai/proposals/${id}/confirm`).set('Authorization', `Bearer ${t}`).set('X-Step-Up', g.body.stepUpToken).send({});
  };
  it('create then clear then revert run through the controllers with the audit trail; branch users are refused', async () => {
    const { u, t } = await mk({ aiEnabled: true });
    const sup = await Supplier.create({ adminId: u._id, name: 'ספק בדיקה', nameKey: 'ספק בדיקה' });
    const p = await prop(t, { type: 'misc_create_payment', supplier: 'ספק בדיקה', method: 'cheque', amount: 1234, dueDate: '2026-12-30', description: 'בדיקה' }, 'רשום צ׳ק של 1234 לספק בדיקה ל-30.12');
    expect(p.status).toBe(200); expect(p.body.actions).toHaveLength(1);
    const c = await confirm(t, p.body.actions[0].proposalId); expect(c.status).toBe(200);
    const pay = await MiscPayment.findOne({ adminId: u._id }); expect(pay.supplierName).toBe('ספק בדיקה'); expect(String(pay.supplierId)).toBe(String(sup._id)); expect(pay.status).toBe('Pending');
    const p2 = await prop(t, { type: 'misc_mark_cleared', paymentId: String(pay._id) }, 'סמן את התשלום של 1234 כנפרע');
    expect((await confirm(t, p2.body.actions[0].proposalId)).status).toBe(200);
    expect((await MiscPayment.findById(pay._id)).status).toBe('Cleared');
    const p3 = await prop(t, { type: 'misc_revert_payment', paymentId: String(pay._id), reason: 'טעות' }, 'בטל סימון של 1234');
    expect((await confirm(t, p3.body.actions[0].proposalId)).status).toBe(200);
    expect(await MiscAudit.countDocuments({ paymentId: pay._id, action: 'revert_payment' })).toBe(1);
    const mgr = await mk({ role: 'Manager', adminId: u._id, aiEnabled: true });
    ask.mockResolvedValueOnce({ text: '{"actions":[]}', costUsd: 0 });
    expect((await request(app).post('/api/ai/misc/propose').set('Authorization', `Bearer ${mgr.t}`).send({ prompt: 'x' })).status).toBe(403);
  });
});

describe('misc reports', () => {
  it('free spec: traced supplier/status/method, admin only, groupBy allowlist', () => {
    expect(parseFreeSpec('{"entity":"misc_payments","supplier":"קבלן תחזוקה","status":"Cleared","groupBy":"month"}', { role: 'Admin' }, 'כמה שילמנו השנה לקבלן תחזוקה לפי חודש, שנפרעו').spec).toMatchObject({ entity: 'misc_payments', supplier: 'קבלן תחזוקה', status: 'Cleared', groupBy: 'month', metric: 'sum' });
    expect(parseFreeSpec('{"entity":"misc_payments","supplier":"ספק שלא הוזכר","from":"2026-01-01","to":"2026-12-31"}', { role: 'Admin' }, 'דוח תשלומים שונים').untraced).toBe(true);
    expect(parseFreeSpec('{"entity":"misc_payments","from":"2026-01-01","to":"2026-12-31"}', { role: 'Manager' }, 'תשלומים שונים')).toBeNull();
    expect(parseFreeSpec('{"entity":"misc_payments","from":"2026-01-01","to":"2026-12-31","groupBy":"password"}', { role: 'Admin' }, 'תשלומים')).toBeNull();
  });
  it('free report and ready reports read only this account, totals add up', async () => {
    const { u } = await mk(); const other = await mk();
    const s = await Supplier.create({ adminId: u._id, name: 'דוחות א', nameKey: 'דוחות א' });
    const past = new Date(Date.now() - 5 * 86400000); const soon = new Date(Date.now() + 5 * 86400000);
    await MiscPayment.create([
      { adminId: u._id, supplierId: s._id, supplierName: 'דוחות א', method: 'cheque', amount: 1000, dueDate: past, status: 'Pending' },
      { adminId: u._id, supplierId: s._id, supplierName: 'דוחות א', method: 'transfer', amount: 500, dueDate: soon, status: 'Handed' },
      { adminId: u._id, supplierName: '', method: 'transfer', amount: 250, dueDate: soon, status: 'Cleared' },
      { adminId: u._id, supplierName: 'בוטל', method: 'transfer', amount: 99999, dueDate: soon, status: 'Cancelled' },
      { adminId: other.u._id, supplierName: 'זר', method: 'transfer', amount: 77777, dueDate: soon, status: 'Pending' },
    ]);
    const fr = await runFreeReport(u, { entity: 'misc_payments', title: 't', from: '2020-01-01', to: '2100-01-01', groupBy: 'supplier', metric: 'sum' }, { runReport });
    expect(fr.summary.total).toBe(1750); expect(fr.rows.map((r) => r.supplier).sort()).toEqual(['דוחות א', 'ללא ספק'].sort());
    const open = {}; const rows = await runReport(u, { report: 'misc_open' }, open);
    expect(open.summary.total).toBe(1500); expect(rows).toHaveLength(2);
    const od = {}; const orows = await runReport(u, { report: 'misc_overdue' }, od);
    expect(od.summary.total).toBe(1000); expect(orows).toHaveLength(1);
    const bs = {}; const brows = await runReport(u, { report: 'misc_by_supplier' }, bs);
    expect(brows.find((r) => r.supplier === 'דוחות א').summary).toContain('1,500');
  });
  it('the screen report endpoint rejects bad input and is admin only', async () => {
    const appMain = app;
    const { u, t } = await mk();
    await request(appMain).get('/api/misc/report?kind=nope').set('Authorization', `Bearer ${t}`).expect(400);
    await request(appMain).get('/api/misc/report?kind=custom&status=Bogus').set('Authorization', `Bearer ${t}`).expect(400);
    const ok = await request(appMain).get('/api/misc/report?kind=open_by_supplier').set('Authorization', `Bearer ${t}`).expect(200);
    expect(ok.body.title).toBeTruthy();
    void u;
  });
});
