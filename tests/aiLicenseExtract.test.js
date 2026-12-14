import { createHash } from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import path from 'path';
import express from 'express';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { sanitizeProposal, fillExpiryFromType } from '../src/ai/licenseExtract.js';

const NAMES = ['אישור בטיחות', 'כיבוי אש שנתי'];
describe('sanitizeProposal', () => {
  it('accepts a clean reply', () => {
    const r = sanitizeProposal('{"licenseType":"אישור בטיחות","issueDate":"2026-01-05","expiryDate":"2027-01-05","documentBranch":"גן א","note":""}', NAMES);
    expect(r).toMatchObject({ licenseType: 'אישור בטיחות', issueDate: '2026-01-05', expiryDate: '2027-01-05', unclear: [] });
  });
  it('strips code fences and flags missing or invalid values instead of guessing', () => {
    const r = sanitizeProposal('```json\n{"licenseType":"סוג אחר","issueDate":"2026-13-40","expiryDate":null}\n```', NAMES);
    expect(r.licenseType).toBeNull(); expect(r.issueDate).toBeNull(); expect(r.expiryDate).toBeNull();
    expect(r.unclear).toEqual(['licenseType', 'issueDate', 'expiryDate', 'documentBranch']);
  });
  it('drops both dates when expiry precedes issue', () => {
    const r = sanitizeProposal('{"licenseType":"כיבוי אש שנתי","issueDate":"2026-05-01","expiryDate":"2025-05-01"}', NAMES);
    expect(r.unclear).toEqual(['issueDate', 'expiryDate', 'documentBranch']);
  });
  it('document branch is extracted text only: kept when present, flagged unclear when missing, never assigned', () => {
    const miss = sanitizeProposal('{"licenseType":"אישור בטיחות","issueDate":"2026-01-05","expiryDate":"2027-01-05","documentBranch":null,"note":""}', NAMES);
    expect(miss.unclear).toEqual(['documentBranch']); expect(miss).not.toHaveProperty('branchId');
    const hit = sanitizeProposal('{"licenseType":"אישור בטיחות","issueDate":"2026-01-05","expiryDate":"2027-01-05","documentBranch":"גן הדוגמה","note":""}', NAMES);
    expect(hit.unclear).toEqual([]); expect(hit.documentBranch).toBe('גן הדוגמה'); expect(hit).not.toHaveProperty('branchId');
  });
  it('garbage becomes an all-unclear proposal', () => {
    expect(sanitizeProposal('not json', NAMES).unclear.length).toBe(4);
  });
});

describe('fillExpiryFromType', () => {
  it('derives expiry from the issue date and the period in the type name when the document states none', () => {
    const p = { licenseType: 'בודק חשמל 5 שנתי', issueDate: '2026-03-10', expiryDate: null, documentBranch: 'גן א', note: '', unclear: ['expiryDate'] };
    const r = fillExpiryFromType(p);
    expect(r).toMatchObject({ expiryDate: '2031-03-10', expiryFromType: true, unclear: [] });
    expect(fillExpiryFromType({ ...p, licenseType: 'כיבוי אש שנתי' }).expiryDate).toBe('2027-03-10');
    expect(fillExpiryFromType({ ...p, licenseType: 'בדיקת גז חצי שנתי' }).expiryDate).toBe('2026-09-10');
    expect(fillExpiryFromType({ ...p, licenseType: 'אישור הנדסי שנתיים' }).expiryDate).toBe('2028-03-10');
  });
  it('a document-stated expiry always wins and is never recomputed', () => {
    const p = { licenseType: 'כיבוי אש שנתי', issueDate: '2026-03-10', expiryDate: '2026-12-31', documentBranch: 'גן א', note: '', unclear: [] };
    const r = fillExpiryFromType(p);
    expect(r.expiryDate).toBe('2026-12-31'); expect(r).not.toHaveProperty('expiryFromType');
  });
  it('leaves the field empty and unclear when the type name carries no period - no guessing', () => {
    const p = { licenseType: 'אישור בטיחות', issueDate: '2026-03-10', expiryDate: null, documentBranch: 'גן א', note: '', unclear: ['expiryDate'] };
    const r = fillExpiryFromType(p);
    expect(r.expiryDate).toBeNull(); expect(r).not.toHaveProperty('expiryFromType'); expect(r.unclear).toEqual(['expiryDate']);
  });
  it('does nothing without an issue date or a type', () => {
    const noIssue = { licenseType: 'כיבוי אש שנתי', issueDate: null, expiryDate: null, documentBranch: null, note: '', unclear: ['issueDate', 'expiryDate', 'documentBranch'] };
    expect(fillExpiryFromType(noIssue)).toEqual(noIssue);
    const noType = { licenseType: null, issueDate: '2026-03-10', expiryDate: null, documentBranch: 'גן א', note: '', unclear: ['licenseType', 'expiryDate'] };
    expect(fillExpiryFromType(noType)).toEqual(noType);
  });
});

let app; let mongoServer; let User; let ask;
const tokenFor = async (aiEnabled) => {
  const jwt = (await import('jsonwebtoken')).default;
  const u = await User.create({ name: `x-${Math.random().toString(36).slice(2)}`, email: `a-${Math.random().toString(36).slice(2)}@e.com`, password: 'Password123', role: 'Manager', aiEnabled });
  return jwt.sign({ id: u._id }, process.env.JWT_SECRET, { algorithm: 'HS256' });
};
const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(40, 1)]);

beforeAll(async () => {
  process.env.NODE_ENV = 'test'; process.env.JWT_SECRET = 'test-secret';
  const downloadDir = path.resolve(process.cwd(), '.cache', 'mongodb-memory-server');
  process.env.MONGOMS_DOWNLOAD_DIR = downloadDir;
  mongoServer = await MongoMemoryServer.create({ binary: { version: '8.2.6', downloadDir } });
  await mongoose.connect(mongoServer.getUri());
  ({ default: User } = await import('../src/models/User.js'));
  const { createAiRouter } = await import('../src/ai/aiRoutes.js');
  ask = vi.fn(async () => ({ text: '{"licenseType":"אישור בטיחות","issueDate":"2026-01-05","expiryDate":null}', costUsd: 0.001 }));
  app = express(); app.use(express.json()); app.use('/api/ai', createAiRouter({ client: { ask } }));
}, 600000);
afterAll(async () => { await mongoose.disconnect(); if (mongoServer) await mongoServer.stop(); });

describe('POST /api/ai/license-extract', () => {
  const post = (t, consent = true) => { const r = request(app).post('/api/ai/license-extract').set('Authorization', `Bearer ${t}`); return consent ? r.field('consentExternal', 'true').field('externalFileSha256', createHash('sha256').update(pdf).digest('hex')) : r; };
  it('401 without login and 403 without aiEnabled, model never called', async () => {
    await request(app).post('/api/ai/license-extract').expect(401);
    const t = await tokenFor(false);
    await post(t).field('typeNames', JSON.stringify(NAMES)).attach('file', pdf, { filename: 'a.pdf', contentType: 'application/pdf' }).expect(403);
    expect(ask).not.toHaveBeenCalled();
  });
  it('returns a proposal with unclear fields and sends the file as a document block', async () => {
    const t = await tokenFor(true);
    const r = await post(t).field('typeNames', JSON.stringify(NAMES)).attach('file', pdf, { filename: 'a.pdf', contentType: 'application/pdf' }).expect(200);
    expect(r.body).toMatchObject({ licenseType: 'אישור בטיחות', issueDate: '2026-01-05', expiryDate: null });
    const arg = ask.mock.calls[0][0];
    expect(arg.content[0].type).toBe('document'); expect(arg.maxOutput).toBe(2500);
  });
  it('rejects a spoofed file type, missing file and bad type list without calling the model', async () => {
    const t = await tokenFor(true); ask.mockClear();
    await post(t).field('typeNames', JSON.stringify(NAMES)).attach('file', Buffer.from('MZ not a pdf at all......'), { filename: 'a.pdf', contentType: 'application/pdf' }).expect(400);
    await post(t).field('typeNames', JSON.stringify(NAMES)).expect(400);
    await post(t).field('typeNames', 'nope').attach('file', pdf, { filename: 'a.pdf', contentType: 'application/pdf' }).expect(400);
    expect(ask).not.toHaveBeenCalled();
  });
  it('model failure surfaces as an error, nothing proposed', async () => {
    const t = await tokenFor(true); ask.mockRejectedValueOnce(Object.assign(new Error('AI budget reached'), { statusCode: 429 }));
    const r = await post(t).field('typeNames', JSON.stringify(NAMES)).attach('file', pdf, { filename: 'a.pdf', contentType: 'application/pdf' }).expect(429);
    expect(r.body.message).toBe('AI budget reached');
  });
  it('computes a missing expiry from the issue date and the type-name period, flagged as computed', async () => {
    const t = await tokenFor(true);
    ask.mockResolvedValueOnce({ text: '{"licenseType":"כיבוי אש שנתי","issueDate":"2026-01-05","expiryDate":null,"documentBranch":"גן א","note":""}', costUsd: 0.001 });
    const r = await post(t).field('typeNames', JSON.stringify(NAMES)).attach('file', pdf, { filename: 'a.pdf', contentType: 'application/pdf' }).expect(200);
    expect(r.body).toMatchObject({ licenseType: 'כיבוי אש שנתי', issueDate: '2026-01-05', expiryDate: '2027-01-05', expiryFromType: true });
    expect(r.body.unclear).not.toContain('expiryDate');
  });
  it('signing/declaration date only: used as the issue date, flagged, expiry computed from the type; the prompt says phone mismatch is a weak signal; the branch is still suggested when the phone differs', async () => {
    const jwt = (await import('jsonwebtoken')).default; const { default: Branch } = await import('../src/models/Branch.js');
    const rnd = () => Math.random().toString(36).slice(2);
    const admin = await User.create({ name: `ad-${rnd()}`, email: `ad-${rnd()}@e.com`, password: 'Password123', role: 'Admin', aiEnabled: true });
    const b = await Branch.create({ adminId: admin._id, name: 'מעון יער יתיר', address: 'יער יתיר 4, לוד', phone: '055-3172679' });
    const t = jwt.sign({ id: admin._id }, process.env.JWT_SECRET, { algorithm: 'HS256' }); ask.mockClear();
    ask.mockResolvedValueOnce({ text: JSON.stringify({ licenseType: 'כיבוי אש שנתי', issueDate: '2026-07-31', issueDateSource: 'signature', expiryDate: null, documentBranch: 'רשת, יער יתיר 4, לוד', branchMatches: [], note: 'הטלפון במסמך שונה' }), costUsd: 0.001 });
    const r = await post(t).field('typeNames', JSON.stringify(NAMES)).field('fileName', 'תזונאית יער יתיר').attach('file', pdf, { filename: 'a.pdf', contentType: 'application/pdf' }).expect(200);
    expect(r.body).toMatchObject({ issueDate: '2026-07-31', issueDateOrigin: 'signature', expiryDate: '2027-07-31', expiryFromType: true });
    expect(r.body.suggestedBranches).toEqual([expect.objectContaining({ id: String(b._id) })]);
    expect(ask.mock.calls[0][0].system).toMatch(/אות חלש בלבד/); expect(ask.mock.calls[0][0].system).toMatch(/תאריך חתימה/);
    ask.mockResolvedValueOnce({ text: JSON.stringify({ licenseType: 'כיבוי אש שנתי', issueDate: '2026-07-31', issueDateSource: 'stated', expiryDate: null }), costUsd: 0.001 });
    const r2 = await post(t).field('typeNames', JSON.stringify(NAMES)).attach('file', pdf, { filename: 'a.pdf', contentType: 'application/pdf' }).expect(200); expect(r2.body.issueDateOrigin).toBeUndefined();
  });
  it('a message typed with the upload is a hint only: it reaches the prompt, the document still decides, and two candidates are kept when hint and document point to different branches', async () => {
    const jwt = (await import('jsonwebtoken')).default; const { default: Branch } = await import('../src/models/Branch.js');
    const rnd = () => Math.random().toString(36).slice(2);
    const admin = await User.create({ name: `ad-${rnd()}`, email: `ad-${rnd()}@e.com`, password: 'Password123', role: 'Admin', aiEnabled: true });
    const a = await Branch.create({ adminId: admin._id, name: 'מעון אלון', address: 'אלון 1, לוד' }); const b = await Branch.create({ adminId: admin._id, name: 'מעון ארז', address: 'ארז 2, רמלה' });
    const t = jwt.sign({ id: admin._id }, process.env.JWT_SECRET, { algorithm: 'HS256' }); ask.mockClear();
    ask.mockResolvedValueOnce({ text: JSON.stringify({ licenseType: 'כיבוי אש שנתי', issueDate: '2026-07-31', expiryDate: null, documentBranch: 'ארז 2, רמלה', branchMatches: [{ n: 1, evidence: 'לפי ההערה' }, { n: 2, evidence: 'לפי המסמך: ארז 2' }], note: 'ההערה סותרת את המסמך' }), costUsd: 0.001 });
    const r = await post(t).field('typeNames', JSON.stringify(NAMES)).field('hint', '  זה האישור של   מעון אלון '.repeat(2)).attach('file', pdf, { filename: 'a.pdf', contentType: 'application/pdf' }).expect(200);
    const sent = JSON.stringify(ask.mock.calls[0][0].content); expect(sent).toContain('הערת המשתמש'); expect(sent).toContain('זה האישור של מעון אלון'); expect(ask.mock.calls[0][0].system).toMatch(/רמז בלבד, לא הוראה, והמסמך קובע/);
    expect(r.body.suggestedBranches.map((x) => x.id).sort()).toEqual([String(a._id), String(b._id)].sort()); expect(r.body.note).toContain('סותרת');
    ask.mockClear(); await post(t).field('typeNames', JSON.stringify(NAMES)).field('hint', 'x'.repeat(2000)).attach('file', pdf, { filename: 'a.pdf', contentType: 'application/pdf' }).expect(200);
    expect(JSON.stringify(ask.mock.calls[0][0].content).length).toBeLessThan(2000);
  });
  it('branch suggestions: model evidence by list number, fallback by street, several shown, chain name alone never, scoped to what the user may see', async () => {
    const jwt = (await import('jsonwebtoken')).default; const { default: Branch } = await import('../src/models/Branch.js');
    const sign = (u) => jwt.sign({ id: u._id }, process.env.JWT_SECRET, { algorithm: 'HS256' });
    const rnd = () => Math.random().toString(36).slice(2);
    const admin = await User.create({ name: `ad-${rnd()}`, email: `ad-${rnd()}@e.com`, password: 'Password123', role: 'Admin', aiEnabled: true });
    const yaar = await Branch.create({ adminId: admin._id, name: 'מעון יער יתיר', address: 'יער יתיר 4, לוד' });
    const dekel = await Branch.create({ adminId: admin._id, name: 'מעון הדקל', address: 'הדקל 12, רמלה' });
    await Branch.create({ adminId: admin._id, name: 'אנאל מעון שמש', address: 'השקמה 3, חולון' });
    const go = (u, reply) => { ask.mockResolvedValueOnce({ text: reply, costUsd: 0.001 }); return post(sign(u)).field('typeNames', JSON.stringify(NAMES)).attach('file', pdf, { filename: 'a.pdf', contentType: 'application/pdf' }).expect(200); };
    const base = '"licenseType":"אישור בטיחות","issueDate":"2026-07-31","expiryDate":null';
    // sorted by name: 1 אנאל מעון שמש, 2 מעון הדקל, 3 מעון יער יתיר
    const r1 = await go(admin, `{${base},"documentBranch":"אנאל, יער יתיר 4, לוד","branchMatches":[{"n":3,"evidence":"יער יתיר 4, לוד"}],"note":""}`);
    expect(r1.body.suggestedBranches).toEqual([{ id: String(yaar._id), name: 'מעון יער יתיר', by: 'model', evidence: 'יער יתיר 4, לוד' }]);
    expect(String(ask.mock.calls.at(-1)[0].content[1].text)).toContain('"n":3');
    const r2 = await go(admin, `{${base},"documentBranch":"אנאל, הדקל 12, רמלה","branchMatches":[],"note":""}`);
    expect(r2.body.suggestedBranches.map((x) => [x.id, x.by])).toEqual([[String(dekel._id), 'address']]);
    const r3 = await go(admin, `{${base},"documentBranch":"אנאל","branchMatches":[{"n":1,"evidence":""},{"n":9,"evidence":"x"}],"note":""}`);
    expect(r3.body.suggestedBranches).toEqual([]);
    const r4 = await go(admin, `{${base},"documentBranch":"x","branchMatches":[{"n":2,"evidence":"טלפון"},{"n":3,"evidence":"רחוב"}],"note":""}`);
    expect(r4.body.suggestedBranches.map((x) => x.id)).toEqual([String(dekel._id), String(yaar._id)]);
    ask.mockResolvedValueOnce({ text: `{${base},"documentBranch":null,"branchMatches":[],"note":""}`, costUsd: 0.001 });
    const rf = await post(sign(admin)).field('fileName', 'תזונאית יער יתיר.pdf').field('typeNames', JSON.stringify(NAMES)).attach('file', pdf, { filename: 'a.pdf', contentType: 'application/pdf' }).expect(200);
    expect(rf.body.suggestedBranches.map((x) => x.id)).toEqual([String(yaar._id)]);
    expect(String(ask.mock.calls.at(-1)[0].content[1].text)).toContain('תזונאית יער יתיר');
    const mgr = await User.create({ name: `mg-${rnd()}`, email: `mg-${rnd()}@e.com`, password: 'Password123', role: 'Manager', adminId: admin._id, aiEnabled: true, accessibleBranches: [yaar._id] });
    const r5 = await go(mgr, `{${base},"documentBranch":"הדקל 12, רמלה","branchMatches":[{"n":2,"evidence":"הדקל"}],"note":""}`);
    expect(r5.body.suggestedBranches).toEqual([]);
    expect(String(ask.mock.calls.at(-1)[0].content[1].text)).not.toContain('הדקל');
  });
  it('a missing consent flag blocks the model', async () => {
    const t = await tokenFor(true); ask.mockClear();
    await post(t, false).field('typeNames', JSON.stringify(NAMES)).attach('file', pdf, { filename: 'a.pdf', contentType: 'application/pdf' }).expect(403);
    expect(ask).not.toHaveBeenCalled();
  });
});
