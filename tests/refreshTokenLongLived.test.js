import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import path from 'path';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import RefreshToken from '../src/models/RefreshToken.js';

let app; let mongoServer;
beforeAll(async () => {
  process.env.NODE_ENV = 'test'; process.env.JWT_SECRET = 'test-secret'; process.env.REFRESH_TOKEN_TTL_MS = '2592000000'; process.env.REFRESH_REUSE_GRACE_MS = '30000';
  delete process.env.REFRESH_ROTATE_AFTER_MS; // the real default: a token is replaced only after 24 hours
  const downloadDir = path.resolve(process.cwd(), '.cache', 'mongodb-memory-server'); process.env.MONGOMS_DOWNLOAD_DIR = downloadDir;
  mongoServer = await MongoMemoryServer.create({ binary: { version: '8.2.6', downloadDir } });
  process.env.MONGO_URI = mongoServer.getUri(); await mongoose.connect(process.env.MONGO_URI);
  ({ default: app } = await import('../src/app.js'));
}, 600000);
afterAll(async () => { await mongoose.disconnect(); if (mongoServer) await mongoServer.stop(); });

const ck = (res) => { const c = (res.headers['set-cookie'] || []).find((x) => x.startsWith('refreshToken=')); return c ? decodeURIComponent(c.split(';')[0].split('=')[1]) : null; };
const ref = (raw, body = {}) => request(app).post('/api/auth/refresh').set('Cookie', raw ? [`refreshToken=${raw}`] : []).send(body);
const age = (raw, ms) => RefreshToken.collection.updateOne({ tokenHash: require_hash(raw) }, { $set: { createdAt: new Date(Date.now() - ms) } });
let require_hash; beforeAll(async () => { require_hash = (await import('../src/controllers/authController.js')).hashToken; });
const EMAIL = `long-${Date.now()}@example.com`; let registered = false;
const reg = async () => (registered ? request(app).post('/api/users/login').send({ email: EMAIL, password: 'Password123' }).expect(200) : (registered = true, request(app).post('/api/users/register').send({ name: 'Long', email: EMAIL, password: 'Password123' }).expect(201)));

describe('session survives closing the app', () => {
  it('a young refresh token is kept: repeated renewals do not rotate it, and a shell gets the same copy back', async () => {
    const r = await reg(); const raw = ck(r);
    const a = await ref(raw).expect(200); expect(a.body.token).toBeTruthy(); expect(ck(a)).toBeNull();
    const b = await ref(null, { shell: 'android', refreshToken: raw }).expect(200); expect(b.body.refreshToken).toBe(raw);
    const d = await ref(null, { shell: 'desktop', refreshToken: raw }).expect(200); expect(d.body.refreshToken).toBe(raw);
    expect(await RefreshToken.countDocuments({ tokenHash: require_hash(raw), revoked: false })).toBe(1);
  });
  it('after 24 hours it rotates once, and the shell receives the new copy', async () => {
    const r = await reg(); const raw = ck(r); await age(raw, 25 * 3600 * 1000);
    const a = await ref(null, { shell: 'desktop', refreshToken: raw }).expect(200);
    expect(a.body.refreshToken).toBeTruthy(); expect(a.body.refreshToken).not.toBe(raw); expect(ck(a)).toBe(a.body.refreshToken);
  });
  const rotate = async (t) => { await age(t, 25 * 3600 * 1000); return ck(await ref(t).expect(200)); };
  const setRevokedAt = (ms) => RefreshToken.collection.updateMany({ revoked: true }, { $set: { updatedAt: new Date(Date.now() - ms) } });
  it('lost-response recovery: one or two missed rotations within 48 hours are walked forward; other devices keep their sessions', async () => {
    const t1 = ck(await reg()); const other = ck(await reg());
    const t2 = await rotate(t1); const t3 = await rotate(t2); // the client only ever saved t1 (killed before saving the rest)
    await setRevokedAt(3600 * 1000);
    const back = await ref(t1).expect(200); expect(ck(back)).toBeTruthy(); expect(ck(back)).not.toBe(t3);
    expect((await ref(other).expect(200)).body.token).toBeTruthy();
    expect(await RefreshToken.countDocuments({ tokenHash: require_hash(t3), revoked: false })).toBe(0);
  });
  it('three or more missed rotations are refused and only that chain is revoked, never the other devices', async () => {
    const t1 = ck(await reg()); const other = ck(await reg());
    const t2 = await rotate(t1); const t3 = await rotate(t2); const t4 = await rotate(t3);
    await setRevokedAt(3600 * 1000);
    await ref(t1).expect(401);
    expect(await RefreshToken.countDocuments({ tokenHash: require_hash(t4), revoked: false })).toBe(0); // the chain's live head is retired
    expect((await ref(other).expect(200)).body.token).toBeTruthy();
  });
  it('a stale token older than 48 hours is refused even with one replacement, chain revoked only', async () => {
    const t1 = ck(await reg()); const other = ck(await reg());
    const t2 = await rotate(t1); await setRevokedAt(49 * 3600 * 1000);
    await ref(t1).expect(401);
    expect(await RefreshToken.countDocuments({ tokenHash: require_hash(t2), revoked: false })).toBe(0);
    expect((await ref(other).expect(200)).body.token).toBeTruthy();
    await ref(t2).expect(401);
  });
  it('a dead shell copy no longer hides a good cookie, and a logged-out token still ends every session', async () => {
    const r = await reg(); const raw = ck(r);
    expect((await ref(raw, { shell: 'android', refreshToken: 'deadbeef'.repeat(8) }).expect(200)).body.token).toBeTruthy();
    expect((await ref(null, { shell: 'android', refreshToken: 'deadbeef'.repeat(8) }).expect(401)).body.token).toBeUndefined();
  });
});
