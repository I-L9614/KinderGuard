import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import path from 'path';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import * as webpush from 'web-push';

// Web-push subscription API: the VAPID key endpoint reflects server config,
// subscribe upserts per device and is scoped to the signed-in user, and the
// settings self-test push refuses cleanly when the user has no device.
let app;
let mongoServer;
let adminToken;
const PASSWORD = 'Password123';

beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = 'test-secret';
  process.env.REFRESH_TOKEN_TTL_MS = '2592000000';
  process.env.S3_BUCKET_NAME = 'test-bucket';
  process.env.S3_REGION = 'us-east-1';
  process.env.LOGIN_RATE_LIMIT_MAX = '1000';
  const keys = webpush.generateVAPIDKeys();
  process.env.VAPID_PUBLIC_KEY = keys.publicKey;
  process.env.VAPID_PRIVATE_KEY = keys.privateKey;
  const downloadDir = path.resolve(process.cwd(), '.cache', 'mongodb-memory-server');
  process.env.MONGOMS_DOWNLOAD_DIR = downloadDir;
  mongoServer = await MongoMemoryServer.create({ binary: { version: '8.2.6', downloadDir } });
  process.env.MONGO_URI = mongoServer.getUri();
  await mongoose.connect(process.env.MONGO_URI);
  ({ default: app } = await import('../src/app.js'));
  const admin = await request(app).post('/api/users/register').send({ name: 'Admin', email: `push-admin-${Date.now()}@example.com`, password: PASSWORD }).expect(201);
  adminToken = admin.body.token;
}, 600000);

afterAll(async () => {
  await mongoose.disconnect();
  if (mongoServer) await mongoServer.stop();
});

const subscription = (n = 1) => ({
  endpoint: `https://push.example.com/reg/abc${n}`,
  keys: { p256dh: 'BExampleP256dhKeyExampleP256dhKeyExampleP256dhKeyExampleP256dhKeyExampleP256dhKe', auth: 'exampleAuth16bytes' },
});

describe('push key endpoint', () => {
  it('reports enabled with the public key when VAPID keys are configured', async () => {
    const res = await request(app).get('/api/push/key').expect(200);
    expect(res.body.enabled).toBe(true);
    expect(res.body.publicKey).toBe(process.env.VAPID_PUBLIC_KEY);
  });
});

describe('push subscriptions', () => {
  it('requires login', async () => {
    await request(app).post('/api/push/subscriptions').send(subscription()).expect(401);
    await request(app).delete('/api/push/subscriptions').send({ endpoint: 'https://push.example.com/reg/abc1' }).expect(401);
  });

  it('registers a device and upserts the same endpoint on repeat', async () => {
    await request(app).post('/api/push/subscriptions').set('Authorization', `Bearer ${adminToken}`).send(subscription()).expect(201);
    await request(app).post('/api/push/subscriptions').set('Authorization', `Bearer ${adminToken}`).send(subscription()).expect(201);
    const PushSubscription = (await import('../src/models/PushSubscription.js')).default;
    expect(await PushSubscription.countDocuments({ endpoint: subscription().endpoint })).toBe(1);
  });

  it('rejects invalid subscriptions', async () => {
    await request(app).post('/api/push/subscriptions').set('Authorization', `Bearer ${adminToken}`).send({ endpoint: 'http://not-https.example.com', keys: { p256dh: 'a', auth: 'b' } }).expect(400);
    await request(app).post('/api/push/subscriptions').set('Authorization', `Bearer ${adminToken}`).send({ endpoint: 'https://push.example.com/x' }).expect(400);
  });

  it('unsubscribes the device of the caller only', async () => {
    await request(app).post('/api/push/subscriptions').set('Authorization', `Bearer ${adminToken}`).send(subscription(2)).expect(201);
    await request(app).delete('/api/push/subscriptions').set('Authorization', `Bearer ${adminToken}`).send({ endpoint: subscription(2).endpoint }).expect(200);
    const PushSubscription = (await import('../src/models/PushSubscription.js')).default;
    expect(await PushSubscription.countDocuments({ endpoint: subscription(2).endpoint })).toBe(0);
  });

  it('test push says 404 when the user has no registered device', async () => {
    const email = `push-nodev-${Date.now()}@example.com`;
    await request(app).post('/api/users').set('Authorization', `Bearer ${adminToken}`).send({ name: 'NoDevice', email, password: PASSWORD }).expect(201);
    const login = await request(app).post('/api/users/login').send({ email, password: PASSWORD }).expect(200);
    await request(app).post('/api/push/test').set('Authorization', `Bearer ${login.body.token}`).expect(404);
  });

  it('reports the registered device count for the caller only', async () => {
    const before = await request(app).get('/api/push/subscriptions/count').set('Authorization', `Bearer ${adminToken}`).expect(200);
    await request(app).post('/api/push/subscriptions').set('Authorization', `Bearer ${adminToken}`).send(subscription(9)).expect(201);
    const after = await request(app).get('/api/push/subscriptions/count').set('Authorization', `Bearer ${adminToken}`).expect(200);
    expect(after.body.count).toBe(before.body.count + 1);
    await request(app).get('/api/push/subscriptions/count').expect(401);
  });
});
