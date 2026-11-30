import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import path from 'path';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import crypto from 'crypto';
import RefreshToken from '../src/models/RefreshToken.js';

let app;
let mongoServer;
let email;

beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = 'test-secret';
  process.env.REFRESH_TOKEN_TTL_MS = '2592000000';
  process.env.REFRESH_REUSE_GRACE_MS = '30000';
  const downloadDir = path.resolve(process.cwd(), '.cache', 'mongodb-memory-server');
  process.env.MONGOMS_DOWNLOAD_DIR = downloadDir;
  mongoServer = await MongoMemoryServer.create({ binary: { version: '8.2.6', downloadDir } });
  process.env.MONGO_URI = mongoServer.getUri();
  await mongoose.connect(process.env.MONGO_URI);
  ({ default: app } = await import('../src/app.js'));
  email = `shell-prec-${Date.now()}@example.com`;
  await request(app).post('/api/users/register').send({ name: 'Shell Admin', email, password: 'Password123' }).expect(201);
}, 600000);

afterAll(async () => { await mongoose.disconnect(); if (mongoServer) await mongoServer.stop(); });

const cookieToken = (res) => {
  const cookie = (res.headers['set-cookie'] || []).find((c) => c.startsWith('refreshToken='));
  return cookie ? decodeURIComponent(cookie.split(';')[0].split('=')[1]) : null;
};

const login = () => request(app).post('/api/users/login').send({ email, password: 'Password123' }).expect(200);
const hash = (raw) => crypto.createHash('sha256').update(raw).digest('hex');

describe('Android shell token precedence (notification cold-start path)', () => {
  it('a shell refresh with a fresh body token ignores a stale rotated cookie instead of nuking every session', async () => {
    const raw1 = cookieToken(await login());
    expect(raw1).toBeTruthy();

    // The shell rotates twice: raw1 -> raw2 -> raw3. raw1's replacement (raw2)
    // is itself revoked by the second rotation, so presenting raw1 can no
    // longer forward-rotate; past the grace window that is the replay path.
    const r2 = await request(app).post('/api/auth/refresh').send({ shell: 'android', refreshToken: raw1 }).expect(200);
    const raw2 = r2.body.refreshToken;
    expect(raw2).toBeTruthy();
    const r3 = await request(app).post('/api/auth/refresh').send({ shell: 'android', refreshToken: raw2 }).expect(200);
    const raw3 = r3.body.refreshToken;
    expect(raw3).toBeTruthy();

    // A second live session (another device) that must survive.
    const rawOther = cookieToken(await login());
    const userId = (await RefreshToken.findOne({ tokenHash: hash(raw1) })).user;
    // Registration session + raw3 + rawOther.
    expect(await RefreshToken.countDocuments({ user: userId, revoked: false })).toBe(3);

    // Age raw1 past the grace window so presenting it is the replay case.
    await RefreshToken.updateOne({ tokenHash: hash(raw1) }, { $set: { updatedAt: new Date(Date.now() - 60000) } }, { timestamps: false });

    // Cold start from a notification tap: the TWA cookie jar still holds the
    // stale raw1, while the shell's own copy is the live raw3. The body token
    // must win; the stale cookie must not trigger the replay nuke.
    const cold = await request(app).post('/api/auth/refresh')
      .set('Cookie', [`refreshToken=${raw1}`])
      .send({ shell: 'android', refreshToken: raw3 })
      .expect(200);
    expect(cold.body.token).toBeTruthy();
    expect(cold.body.refreshToken).toBeTruthy();

    // No mass revocation: the other device still refreshes.
    expect(await RefreshToken.countDocuments({ user: userId, revoked: false })).toBeGreaterThanOrEqual(2);
    await request(app).post('/api/auth/refresh').set('Cookie', [`refreshToken=${rawOther}`]).expect(200);
  });

  it('a shell logout revokes the body token session, not a stale cookie session', async () => {
    const rawCookie = cookieToken(await login());
    const r = await request(app).post('/api/auth/refresh').send({ shell: 'android', refreshToken: rawCookie }).expect(200);
    const rawShell = r.body.refreshToken;
    const shellDocBefore = await RefreshToken.findOne({ tokenHash: hash(rawShell) });
    expect(shellDocBefore.revoked).toBe(false);

    await request(app).post('/api/auth/logout')
      .set('Cookie', [`refreshToken=${rawCookie}`])
      .send({ shell: 'android', refreshToken: rawShell })
      .expect(204);

    const shellDocAfter = await RefreshToken.findOne({ tokenHash: hash(rawShell) });
    expect(shellDocAfter.revoked).toBe(true);
  });
});
