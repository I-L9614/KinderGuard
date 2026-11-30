// Session-cap eviction: a device whose token was retired by the cap gets a
// plain 401 on its next refresh and signs in again - it must NOT nuke every
// other session of the user (the recurring "the app logged me out" cascade).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import path from 'path';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import RefreshToken from '../src/models/RefreshToken.js';

let app;
let mongoServer;

beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = 'test-secret';
  process.env.REFRESH_TOKEN_TTL_MS = '2592000000';
  process.env.REFRESH_REUSE_GRACE_MS = '30000';
  process.env.REFRESH_TOKEN_LIMIT = '2'; // tiny cap so the test evicts quickly
  const downloadDir = path.resolve(process.cwd(), '.cache', 'mongodb-memory-server');
  process.env.MONGOMS_DOWNLOAD_DIR = downloadDir;
  mongoServer = await MongoMemoryServer.create({ binary: { version: '8.2.6', downloadDir } });
  process.env.MONGO_URI = mongoServer.getUri();
  await mongoose.connect(process.env.MONGO_URI);
  ({ default: app } = await import('../src/app.js'));
}, 600000);

afterAll(async () => { await mongoose.disconnect(); if (mongoServer) await mongoServer.stop(); });

const cookieToken = (res) => {
  const cookie = (res.headers['set-cookie'] || []).find((c) => c.startsWith('refreshToken='));
  return cookie ? decodeURIComponent(cookie.split(';')[0].split('=')[1]) : null;
};

describe('session-cap eviction', () => {
  it('an evicted device is refused without revoking the surviving sessions', async () => {
    const email = `evict-${Date.now()}@example.com`;
    await request(app).post('/api/users/register').send({ name: 'Evict Admin', email, password: 'Password123' }).expect(201);
    const login = (device) => request(app).post('/api/users/login').set('User-Agent', device).send({ email, password: 'Password123' }).expect(200);

    const phone = cookieToken(await login('phone'));
    const pc = cookieToken(await login('pc'));
    const tablet = cookieToken(await login('tablet')); // cap 2 -> evicts the phone token
    expect(phone && pc && tablet).toBeTruthy();

    // The phone's next refresh is refused...
    await request(app).post('/api/auth/refresh').set('Cookie', [`refreshToken=${phone}`]).expect(401);
    // ...and marks the token as an eviction, not a theft replay.
    const evicted = await RefreshToken.findOne({ tokenHash: (await import('crypto')).createHash('sha256').update(phone).digest('hex') });
    expect(evicted.revoked).toBe(true);
    expect(evicted.revokedReason).toBe('eviction');
    // The other sessions still refresh fine (no mass revocation).
    const stillGood = await request(app).post('/api/auth/refresh').set('Cookie', [`refreshToken=${pc}`]).expect(200);
    expect(cookieToken(stillGood)).toBeTruthy();
  }, 30000);
});
