import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import path from 'path';
import express from 'express';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { routeAiPrompt } from '../frontend/aiRoute.js';
import { parseConverse } from '../src/ai/aiRoutes.js';

describe('a list asked for in order to choose', () => {
  it('is routed to choice buttons for any topic, only when the user is choosing', () => {
    expect(routeAiPrompt('תן לי את רשימת סוגי האישורים כדי שאבחר מה להפיק עליו דוח לפי סניף', { admin: false })).toEqual({ kind: 'choices', list: 'license_types' });
    expect(routeAiPrompt('תציג לי את הסניפים לבחירה', {})).toEqual({ kind: 'choices', list: 'branches' });
    expect(routeAiPrompt('איזה ספקים יש כדי שאבחר', {})).toEqual({ kind: 'choices', list: 'suppliers' });
    expect(routeAiPrompt('תן לי את המשימות כדי לבחור', {})).toEqual({ kind: 'choices', list: 'tasks' });
    expect(routeAiPrompt('איזה דוחות יש כדי שאבחר', {})).toEqual({ kind: 'choices', list: 'reports' });
    // no choosing cue: the usual routing is unchanged
    expect(routeAiPrompt('תן לי אישורים שפג תוקפם', {})).toEqual({ kind: 'mode', mode: 'reports' });
  });
  it('the conversation model may ask for a list, only a known one, and an Admin-only list never reaches a Manager', () => {
    const raw = (list) => JSON.stringify({ reply: 'הנה הרשימה', action: { mode: 'choices', list } });
    expect(parseConverse(raw('license_types'), 'Manager').action).toMatchObject({ mode: 'choices', list: 'license_types' });
    expect(parseConverse(raw('drop_table'), 'Admin').action).toBeNull();
    expect(parseConverse(raw('users'), 'Manager').action).toBeNull();
    expect(parseConverse(raw('users'), 'Admin').action).toMatchObject({ list: 'users' });
  });
});

let app; let mongoServer; let User; let Branch; let LicenseType; let Supplier; let Task;
const mk = async (extra) => {
  const jwt = (await import('jsonwebtoken')).default;
  const u = await User.create({ name: `u${Math.random().toString(36).slice(2)}`, email: `c-${Math.random().toString(36).slice(2)}@e.com`, password: 'Password123', role: 'Admin', aiEnabled: true, ...extra });
  return { u, t: jwt.sign({ id: u._id }, process.env.JWT_SECRET, { algorithm: 'HS256' }) };
};
beforeAll(async () => {
  process.env.NODE_ENV = 'test'; process.env.JWT_SECRET = 'test-secret';
  const downloadDir = path.resolve(process.cwd(), '.cache', 'mongodb-memory-server'); process.env.MONGOMS_DOWNLOAD_DIR = downloadDir;
  mongoServer = await MongoMemoryServer.create({ binary: { version: '8.2.6', downloadDir } }); await mongoose.connect(mongoServer.getUri());
  ({ default: User } = await import('../src/models/User.js')); ({ default: Branch } = await import('../src/models/Branch.js')); ({ default: LicenseType } = await import('../src/models/LicenseType.js'));
  ({ default: Supplier } = await import('../src/models/Supplier.js')); ({ default: Task } = await import('../src/models/Task.js'));
  const { createAiRouter } = await import('../src/ai/aiRoutes.js');
  const ask = vi.fn(async () => ({ text: '{}', costUsd: 0 }));
  app = express(); app.use(express.json()); app.use('/api/ai', createAiRouter({ client: { ask } }));
}, 600000);
afterAll(async () => { await mongoose.disconnect(); if (mongoServer) await mongoServer.stop(); });
const get = (t, list) => request(app).get(`/api/ai/choices?list=${list}`).set('Authorization', `Bearer ${t}`);

describe('GET /api/ai/choices', () => {
  it('returns the real names within the caller\'s permissions, nothing from another account, Admin-only lists refused for managers', async () => {
    const a = await mk(); const o = await mk(); const b1 = await Branch.create({ adminId: a.u._id, name: 'ב-אחד' }); const b2 = await Branch.create({ adminId: a.u._id, name: 'ב-שניים' });
    await Branch.create({ adminId: o.u._id, name: 'FOREIGN-B' }); await Branch.create({ adminId: a.u._id, name: 'משרד', kind: 'property' });
    await LicenseType.create({ adminId: a.u._id, name: 'כיבוי אש ג' }); await LicenseType.create({ adminId: a.u._id, name: 'סוג של ב1', branchId: b1._id }); await LicenseType.create({ adminId: a.u._id, name: 'לא פעיל', active: false }); await LicenseType.create({ adminId: o.u._id, name: 'FOREIGN-T' });
    await Supplier.create({ adminId: a.u._id, name: 'ספק פעיל', nameKey: 'a' }); await Supplier.create({ adminId: a.u._id, name: 'ספק בארכיון', nameKey: 'b', archived: true });
    const m = await mk({ role: 'Manager', adminId: a.u._id, accessibleBranches: [b2._id] });
    const br = (await get(a.t, 'branches').expect(200)).body; expect(br.items).toEqual(['ב-אחד', 'ב-שניים']); expect(JSON.stringify(br)).not.toContain('FOREIGN');
    expect((await get(m.t, 'branches').expect(200)).body.items).toEqual(['ב-שניים']);
    expect((await get(a.t, 'license_types').expect(200)).body.items.slice().sort()).toEqual(['סוג של ב1', 'כיבוי אש ג'].sort());
    expect((await get(m.t, 'license_types').expect(200)).body.items).toEqual(['כיבוי אש ג']); // a type tied to a branch the manager cannot see stays hidden
    expect((await get(a.t, 'suppliers').expect(200)).body.items).toEqual(['ספק פעיל']);
    await get(m.t, 'suppliers').expect(403); await get(m.t, 'users').expect(403); await get(m.t, 'agreements').expect(403);
    await get(a.t, 'passwords').expect(400);
  });
  it('tasks are the caller\'s own open tasks; reports hide Admin-only ones from managers; the list is capped', async () => {
    const a = await mk(); const m = await mk({ role: 'Manager', adminId: a.u._id });
    await Task.create({ adminId: a.u._id, title: 'משימה שלי', assignedTo: m.u._id, createdBy: a.u._id, status: 'To_Do' }); await Task.create({ adminId: a.u._id, title: 'משימה סגורה', assignedTo: m.u._id, createdBy: a.u._id, status: 'Done' }); await Task.create({ adminId: a.u._id, title: 'משימה של אחר', assignedTo: a.u._id, createdBy: a.u._id });
    expect((await get(m.t, 'tasks').expect(200)).body.items).toEqual(['משימה שלי']);
    const rm = (await get(m.t, 'reports').expect(200)).body.items; const ra = (await get(a.t, 'reports').expect(200)).body.items;
    expect(ra.length).toBeGreaterThan(rm.length); expect(rm).not.toContain('צוות המשתמשים בחשבון'); expect(ra).toContain('צוות המשתמשים בחשבון');
    for (let i = 0; i < 70; i += 1) await Branch.create({ adminId: a.u._id, name: `סניף ${String(i).padStart(2, '0')}` });
    const big = (await get(a.t, 'branches').expect(200)).body; expect(big.items.length).toBe(60); expect(big.capped).toBe(true); expect(big.total).toBeGreaterThan(60);
  });
});
