// The real (non-injected) send path must ask the push service for immediate
// delivery: high urgency (FCM high priority, wakes Android from Doze) and a
// bounded one-hour retry window.
import { describe, it, expect, vi } from 'vitest';

vi.mock('web-push', () => ({
  setVapidDetails: vi.fn(),
  sendNotification: vi.fn(async () => ({})),
}));
vi.mock('../src/models/PushSubscription.js', () => ({
  default: {
    find: vi.fn(async () => [{ _id: 's1', userId: 'u1', endpoint: 'https://push.example.com/reg/1', keys: { p256dh: 'k', auth: 'a' } }]),
    deleteOne: vi.fn(async () => ({})),
  },
}));
vi.mock('../src/utils/logger.js', () => ({ default: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

describe('push send options', () => {
  it('sends with high urgency and a one-hour TTL', async () => {
    process.env.VAPID_PUBLIC_KEY = 'BTestPublicKey';
    process.env.VAPID_PRIVATE_KEY = 'test-private-key';
    const { pushToUsers } = await import('../src/services/pushService.js');
    const webpush = await import('web-push');
    const result = await pushToUsers(['u1'], { title: 't', body: 'b' });
    expect(result).toEqual({ attempted: 1, sent: 1 });
    const call = webpush.sendNotification.mock.calls.at(-1);
    expect(call[2]).toEqual({ TTL: 3600, urgency: 'high' });
  });
});
