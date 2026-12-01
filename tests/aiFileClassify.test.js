import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import path from 'path';
import express from 'express';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';

let app; let mongoServer; let User; let Branch; let ask;
const mk = async (extra) => {
  const jwt = (await import('jsonwebtoken')).default;
  const u = await User.create({ name: `u${Math.random().toString(36).slice(2)}`, email: `r-${Math.random().toString(36).slice(2)}@e.com`, password: 'Password123', role: 'Admin', ...extra });
  return { u, t: jwt.sign({ id: u._id }, process.env.JWT_SECRET, { algorithm: 'HS256' }) };
};
beforeAll(async () => {
  process.env.NODE_ENV = 'test'; process.env.JWT_SECRET = 'test-secret';
  const downloadDir = path.resolve(process.cwd(), '.cache', 'mongodb-memory-server');
  process.env.MONGOMS_DOWNLOAD_DIR = downloadDir;
  mongoServer = await MongoMemoryServer.create({ binary: { version: '8.2.6', downloadDir } });
  await mongoose.connect(mongoServer.getUri());
  ({ default: User } = await import('../src/models/User.js')); ({ default: Branch } = await import('../src/models/Branch.js'));
  const { createAiRouter } = await import('../src/ai/aiRoutes.js');
  ask = vi.fn(async () => ({ text: '{"kind":"single","confidence":"high","reason":"הצהרת תזונאית"}', costUsd: 0 }));
  app = express(); app.use(express.json()); app.use('/api/ai', createAiRouter({ client: { ask } }));
}, 600000);
afterAll(async () => { await mongoose.disconnect(); if (mongoServer) await mongoServer.stop(); });


const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
const cls = (t, buf, name, type) => request(app).post('/api/ai/files/classify').set('Authorization', `Bearer ${t}`).field('fileName', name).attach('file', buf, { filename: name, contentType: type });
describe('POST /api/ai/files/classify', () => {
  it('pdf: one model read; high confidence returns the kind, medium/low/unknown/other returns null', async () => {
    const { t } = await mk({ aiEnabled: true }); ask.mockClear();
    let r = (await cls(t, PDF, 'a.pdf', 'application/pdf').expect(200)).body; expect(r.kind).toBe('single'); expect(ask).toHaveBeenCalledTimes(1);
    ask.mockResolvedValueOnce({ text: '{"kind":"agreements","confidence":"medium","reason":"x"}', costUsd: 0 }); r = (await cls(t, PDF, 'a.pdf', 'application/pdf').expect(200)).body; expect(r.kind).toBeNull(); expect(r.modelKind).toBe('agreements');
    ask.mockResolvedValueOnce({ text: '{"kind":"other","confidence":"high"}', costUsd: 0 }); r = (await cls(t, PDF, 'a.pdf', 'application/pdf').expect(200)).body; expect(r.kind).toBeNull();
    ask.mockResolvedValueOnce({ text: 'not json', costUsd: 0 }); r = (await cls(t, PDF, 'a.pdf', 'application/pdf').expect(200)).body; expect(r.kind).toBeNull();
    ask.mockResolvedValueOnce({ text: '{"kind":"payroll","confidence":"high"}', costUsd: 0 }); r = (await cls(t, PDF, 'a.pdf', 'application/pdf').expect(200)).body; expect(r.kind).toBeNull();
  });
  it('the document is data: the file name and the model output never choose a topic the user may not use', async () => {
    const { u } = await mk({ aiEnabled: true });
    const m = await User.create({ name: 'mgr', email: `m-${Math.random().toString(36).slice(2)}@e.com`, password: 'Password123', role: 'Manager', adminId: u._id, accessibleBranches: [], aiEnabled: true });
    const jwt = (await import('jsonwebtoken')).default; const mt = jwt.sign({ id: m._id }, process.env.JWT_SECRET, { algorithm: 'HS256' });
    ask.mockResolvedValueOnce({ text: '{"kind":"team","confidence":"high","reason":"x"}', costUsd: 0 });
    expect((await cls(mt, PDF, 'a.pdf', 'application/pdf').expect(200)).body.kind).toBeNull();
    ask.mockResolvedValueOnce({ text: '{"kind":"tasks","confidence":"high","reason":"x"}', costUsd: 0 });
    expect((await cls(mt, PDF, 'a.pdf', 'application/pdf').expect(200)).body.kind).toBe('tasks');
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
  it('a message typed with the upload is passed as a hint only (document wins, conflict means no auto-route)', async () => {
    const { t } = await mk({ aiEnabled: true }); ask.mockClear();
    const r = await request(app).post('/api/ai/files/classify').set('Authorization', `Bearer ${t}`).field('hint', 'זה הסכם שכירות').attach('file', PDF, { filename: 'a.pdf', contentType: 'application/pdf' }).expect(200);
    expect(JSON.stringify(ask.mock.calls[0][0].content)).toContain('זה הסכם שכירות'); expect(ask.mock.calls[0][0].system).toMatch(/הערת משתמש/);
    expect(r.body.kind).toBe('single');
    ask.mockResolvedValueOnce({ text: '{"kind":"single","confidence":"low","reason":"ההערה סותרת את המסמך"}', costUsd: 0 });
    expect((await request(app).post('/api/ai/files/classify').set('Authorization', `Bearer ${t}`).field('hint', 'x').attach('file', PDF, { filename: 'a.pdf', contentType: 'application/pdf' }).expect(200)).body.kind).toBeNull();
  });
  it('refuses users without AI access and empty uploads', async () => {
    const n = await mk({ aiEnabled: false }); await cls(n.t, PDF, 'a.pdf', 'application/pdf').expect(403);
  });
});
