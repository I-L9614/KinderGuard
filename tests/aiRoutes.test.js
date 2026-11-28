import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import path from 'path';
import express from 'express';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';

let app; let mongoServer; let User; let ask;
const tokenFor = async (aiEnabled) => {
  const jwt = (await import('jsonwebtoken')).default;
  const u = await User.create({ name: `x-${Math.random().toString(36).slice(2)}`, email: `a-${Math.random().toString(36).slice(2)}@e.com`, password: 'Password123', role: 'Manager', aiEnabled });
  return jwt.sign({ id: u._id }, process.env.JWT_SECRET, { algorithm: 'HS256' });
};

beforeAll(async () => {
  process.env.NODE_ENV = 'test'; process.env.JWT_SECRET = 'test-secret';
  const downloadDir = path.resolve(process.cwd(), '.cache', 'mongodb-memory-server');
  process.env.MONGOMS_DOWNLOAD_DIR = downloadDir;
  mongoServer = await MongoMemoryServer.create({ binary: { version: '8.2.6', downloadDir } });
  await mongoose.connect(mongoServer.getUri());
  ({ default: User } = await import('../src/models/User.js'));
  const { createAiRouter } = await import('../src/ai/aiRoutes.js');
  ask = vi.fn(async () => ({ text: 'ok', usage: {}, costUsd: 0 }));
  app = express(); app.use(express.json()); app.use('/api/ai', createAiRouter({ client: { ask } }));
}, 600000);
afterAll(async () => { await mongoose.disconnect(); if (mongoServer) await mongoServer.stop(); });

describe('POST /api/ai/ask', () => {
  it('401 without login, 403 without aiEnabled, model never called', async () => {
    await request(app).post('/api/ai/ask').send({ prompt: 'hi' }).expect(401);
    const t = await tokenFor(false);
    await request(app).post('/api/ai/ask').set('Authorization', `Bearer ${t}`).send({ prompt: 'hi' }).expect(403);
    expect(ask).not.toHaveBeenCalled();
  });
  it('works for an enabled user and validates input', async () => {
    const t = await tokenFor(true);
    const r = await request(app).post('/api/ai/ask').set('Authorization', `Bearer ${t}`).send({ prompt: 'hi' }).expect(200);
    expect(r.body.text).toBe('ok');
    await request(app).post('/api/ai/ask').set('Authorization', `Bearer ${t}`).send({ prompt: '' }).expect(400);
  });
});

describe('conversation reply with optional action', () => {
  it('returns the reply and a validated action; plain text stays plain; admin-only modes are dropped for managers', async () => {
    const t = await tokenFor(true);
    ask.mockResolvedValueOnce({ text: '{"reply":"מכין הצעה לאישור","action":{"mode":"tasks","prompt":"סגור את משימת התשלום לספק"}}', usage: {}, costUsd: 0 });
    const r = await request(app).post('/api/ai/ask').set('Authorization', `Bearer ${t}`).send({ prompt: 'סגור אותה', history: [{ role: 'assistant', text: 'משימה: תשלום לספק' }] }).expect(200);
    expect(r.body.text).toBe('מכין הצעה לאישור'); expect(r.body.action).toEqual({ mode: 'tasks', prompt: 'סגור את משימת התשלום לספק' });
    ask.mockResolvedValueOnce({ text: 'סתם תשובה', usage: {}, costUsd: 0 });
    const r2 = await request(app).post('/api/ai/ask').set('Authorization', `Bearer ${t}`).send({ prompt: 'היי' }).expect(200);
    expect(r2.body).toMatchObject({ text: 'סתם תשובה', action: null });
    ask.mockResolvedValueOnce({ text: '{"reply":"x","action":{"mode":"hack","prompt":"y"}}', usage: {}, costUsd: 0 });
    expect((await request(app).post('/api/ai/ask').set('Authorization', `Bearer ${t}`).send({ prompt: 'a' }).expect(200)).body.action).toBeNull();
  });
  it('flags a repeated request to the model and tells it never to claim no access', async () => {
    const t = await tokenFor(true); ask.mockClear();
    await request(app).post('/api/ai/ask').set('Authorization', `Bearer ${t}`).send({ prompt: 'פתח משימה', duplicate: true }).expect(200);
    expect(ask.mock.calls[0][0].prompt).toContain('בקשה חוזרת'); expect(ask.mock.calls[0][0].system).toContain('כפילויות');
    expect(ask.mock.calls[0][0].system).not.toContain('אין לך גישה לנתוני המערכת ');
  });
});

describe('chat history and the classifier route', () => {
  it('prior turns are passed as context, bounded to 16', async () => {
    const t = await tokenFor(true); ask.mockClear();
    const history = Array.from({ length: 6 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: `הודעה ${i}` }));
    await request(app).post('/api/ai/ask').set('Authorization', `Bearer ${t}`).send({ prompt: 'מאושר', history }).expect(200);
    expect(ask.mock.calls[0][0].prompt).toContain('הודעה 5'); expect(ask.mock.calls[0][0].prompt).toContain('ההודעה הנוכחית של המשתמש: מאושר');
    await request(app).post('/api/ai/ask').set('Authorization', `Bearer ${t}`).send({ prompt: 'x', history: new Array(17).fill({ role: 'user', text: 'a' }) }).expect(400);
  });
  it('route answers only with a listed candidate, otherwise chat; needs AI access', async () => {
    await request(app).post('/api/ai/route').send({ prompt: 'x', candidates: ['team'] }).expect(401);
    const off = await tokenFor(false);
    await request(app).post('/api/ai/route').set('Authorization', `Bearer ${off}`).send({ prompt: 'x', candidates: ['team'] }).expect(403);
    const t = await tokenFor(true);
    ask.mockResolvedValueOnce({ text: 'team', usage: {}, costUsd: 0 });
    expect((await request(app).post('/api/ai/route').set('Authorization', `Bearer ${t}`).send({ prompt: 'x', candidates: ['team', 'licenses'] }).expect(200)).body.mode).toBe('team');
    ask.mockResolvedValueOnce({ text: 'agreements', usage: {}, costUsd: 0 });
    expect((await request(app).post('/api/ai/route').set('Authorization', `Bearer ${t}`).send({ prompt: 'x', candidates: ['team', 'licenses'] }).expect(200)).body.mode).toBe('chat');
    ask.mockRejectedValueOnce(new Error('boom'));
    expect((await request(app).post('/api/ai/route').set('Authorization', `Bearer ${t}`).send({ prompt: 'x', candidates: ['team'] }).expect(200)).body.mode).toBe('chat');
  });
});
