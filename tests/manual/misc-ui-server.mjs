// Local UI fixture server for screenshots: in-memory DB, one admin, two
// suppliers and a handful of misc payments in every state. Not part of the
// test suite.
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

const mongoServer = await MongoMemoryServer.create();
process.env.NODE_ENV = 'development';
process.env.MONGO_URI = mongoServer.getUri('kinderguard-ui-misc');
process.env.JWT_SECRET = 'ui-fixture';
process.env.PORT = '4199';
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

const base = 'http://127.0.0.1:4199';
const login = await fetch(`${base}/api/users/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: 'admin@example.com', password: 'Password123' }),
}).then((r) => r.json());
const auth = { 'Content-Type': 'application/json', Authorization: `Bearer ${login.token}` };

const mk = async (path, body) => fetch(`${base}${path}`, { method: 'POST', headers: auth, body: JSON.stringify(body) }).then((r) => r.json());

const gan = await mk('/api/branches', { name: 'גן שמש' });
const old = await mk('/api/misc/suppliers', { name: 'ספק ישן (לא פעיל)' });
const maintenance = await mk('/api/misc/suppliers', { name: 'קבלן תחזוקה בע״מ', notes: 'תחזוקה שוטפת לכל הגנים' });
const food = await mk('/api/misc/suppliers', { name: 'ספק מזון הדר', notes: 'חשבון חודשי' });

const p1 = await mk('/api/misc/payments', { supplierId: maintenance._id, method: 'cheque', amount: 3500, dueDate: '2026-11-20', description: 'תיקון גג בגן שמש' });
await mk('/api/misc/payments', { supplierId: maintenance._id, method: 'cheque', amount: 1800, dueDate: '2026-12-10', description: 'תחזוקת מזגנים - דצמבר' });
const p3 = await mk('/api/misc/payments', { supplierId: food._id, method: 'transfer', amount: 12400, dueDate: '2026-12-05', description: 'ספקת מזון לחודש נובמבר' });
await mk('/api/misc/payments', { branchId: gan._id, supplierId: maintenance._id, method: 'transfer', amount: 640, dueDate: '2026-12-18', description: 'צבע לחדר פעילות' });
await mk('/api/misc/payments', { method: 'cheque', amount: 750, dueDate: '2026-12-15', description: 'הדפסת חוברות להורים - בלי ספק קבוע' });
await mk('/api/misc/payments', { supplierId: food._id, method: 'transfer', amount: 11900, dueDate: '2027-01-05', description: 'ספקת מזון לחודש דצמבר' });

// p1: handed cheque; p3: already cleared.
await fetch(`${base}/api/misc/payments/${p1._id}/handed`, { method: 'POST', headers: auth });
await fetch(`${base}/api/misc/payments/${p3._id}/cleared`, { method: 'POST', headers: auth });

await fetch(`${base}/api/misc/suppliers/${old._id}/archive`, { method: 'POST', headers: auth });
console.log('FIXTURE_READY');
setInterval(() => {}, 60000);
