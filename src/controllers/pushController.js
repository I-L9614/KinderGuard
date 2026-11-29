import PushSubscription from '../models/PushSubscription.js';
import { pushConfig, pushToUsers } from '../services/pushService.js';
import { getAdminId } from '../utils/access.js';

// The VAPID public key is public by design; the app needs it before it can
// subscribe, and "enabled" lets the UI hide phone-push controls when the
// server has no keys configured (local/dev runs).
export const getPushKey = async (req, res) => {
  const cfg = pushConfig();
  res.json({ enabled: cfg.enabled, publicKey: cfg.enabled ? cfg.publicKey : null });
};

const isValidSubscription = (body) => {
  const endpoint = body?.endpoint;
  const keys = body?.keys;
  if (typeof endpoint !== 'string' || endpoint.length > 1000) return false;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:') return false;
  } catch {
    return false;
  }
  return typeof keys?.p256dh === 'string' && keys.p256dh.length <= 300
    && typeof keys?.auth === 'string' && keys.auth.length <= 300;
};

export const subscribePush = async (req, res) => {
  if (!pushConfig().enabled) return res.status(503).json({ message: 'התראות לטלפון אינן מופעלות בשרת' });
  if (!isValidSubscription(req.body)) return res.status(400).json({ message: 'פרטי הרשמת ההתראות אינם תקינים' });
  await PushSubscription.updateOne(
    { endpoint: req.body.endpoint },
    {
      $set: {
        adminId: getAdminId(req.user),
        userId: req.user._id,
        keys: { p256dh: req.body.keys.p256dh, auth: req.body.keys.auth },
        userAgent: String(req.headers['user-agent'] || '').slice(0, 300),
      },
    },
    { upsert: true },
  );
  res.status(201).json({ ok: true });
};

export const unsubscribePush = async (req, res) => {
  const endpoint = req.body?.endpoint;
  if (typeof endpoint !== 'string' || !endpoint) return res.status(400).json({ message: 'פרטי הרשמת ההתראות אינם תקינים' });
  await PushSubscription.deleteOne({ endpoint, userId: req.user._id });
  res.json({ ok: true });
};

// Settings self-test: one clearly-marked TEST push to the caller's own
// devices, so a real phone can verify the pipeline without a real alert.
export const testPush = async (req, res) => {
  if (!pushConfig().enabled) return res.status(503).json({ message: 'התראות לטלפון אינן מופעלות בשרת' });
  const result = await pushToUsers([req.user._id], {
    title: 'בדיקה · KinderGuard',
    body: 'התראת בדיקה בלבד, לא נתון אמיתי. אם קיבלתם אותה - ההתראות בטלפון עובדות.',
    url: '/?page=alerts',
    tag: `test:${req.user._id}:${Date.now()}`,
  });
  if (!result.attempted) return res.status(404).json({ message: 'למשתמש הזה אין מכשיר רשום להתראות. הפעילו קודם התראות בטלפון.' });
  res.json({ ok: true, sent: result.sent, attempted: result.attempted });
};

// How many devices this user currently has registered. Diagnostic surface for
// "the test said sent but nothing arrived": stale/duplicate registrations
// (e.g. a PWA install next to the Android app) show up here.
export const getPushSubscriptionCount = async (req, res) => {
  const count = await PushSubscription.countDocuments({ userId: req.user._id });
  res.json({ count });
};
