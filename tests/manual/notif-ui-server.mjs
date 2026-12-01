// Local UI fixture for screenshots of the notification-choice settings. Not part of the test suite.
import { MongoMemoryServer } from 'mongodb-memory-server';
const mongoServer = await MongoMemoryServer.create();
process.env.NODE_ENV = 'development';
process.env.MONGO_URI = mongoServer.getUri('kinderguard-ui');
process.env.JWT_SECRET = 'ui-fixture';
process.env.PORT = '4198';
process.env.HOST = '127.0.0.1';
process.env.RATE_LIMIT_MAX = '100000';
const { startServer } = await import('../../src/server.js');
await startServer();
const { default: User } = await import('../../src/models/User.js');
await User.create({ name: 'איתמר לוי', email: 'admin@example.com', password: 'Password123', role: 'Admin' });
console.log('FIXTURE_READY');
setInterval(() => {}, 60000);
