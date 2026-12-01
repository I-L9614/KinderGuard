// Local UI fixture for the assistant file-routing and branch-suggestion screenshots. Not part of the test suite.
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

const mongoServer = await MongoMemoryServer.create();
process.env.NODE_ENV = 'development';
process.env.MONGO_URI = mongoServer.getUri('kinderguard-ui-aifile');
process.env.JWT_SECRET = 'ui-fixture';
process.env.PORT = '4197';
process.env.HOST = '127.0.0.1';

const { startServer } = await import('../../src/server.js');
await startServer();

const { default: User } = await import('../../src/models/User.js');

await User.create({
  name: 'איתמר לוי',
  email: 'admin@example.com',
  password: 'Password123',
  role: 'Admin',
  aiEnabled: true,
});

const base = 'http://127.0.0.1:4197';
const login = await fetch(`${base}/api/users/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: 'admin@example.com', password: 'Password123' }),
}).then((r) => r.json());
const auth = { 'Content-Type': 'application/json', Authorization: `Bearer ${login.token}` };

const mk = async (path, body) => fetch(`${base}${path}`, { method: 'POST', headers: auth, body: JSON.stringify(body) }).then((r) => r.json());

const b1 = await mk('/api/branches', { name: 'מעון יער יתיר', address: 'יער יתיר 4, לוד' });
await mk('/api/branches', { name: 'מעון הדקל', address: 'הדקל 12, רמלה' });
await mk('/api/license-types', { name: 'תזונאית שנתי', branchId: null });
await mk('/api/license-types', { name: 'כיבוי אש שנתי', branchId: null });
console.log('FIXTURE_READY');
setInterval(() => {}, 60000);
