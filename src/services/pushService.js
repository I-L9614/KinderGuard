import * as webpush from 'web-push';
import PushSubscription from '../models/PushSubscription.js';
import logger from '../utils/logger.js';

// Web push (VAPID). Keys come from the environment: VAPID_PUBLIC_KEY and
// VAPID_PRIVATE_KEY, with VAPID_SUBJECT optional. Without both keys push is
// disabled and every send path no-ops, so desktop/local runs stay unaffected.
export const pushConfig = (env = process.env) => {
  const publicKey = env.VAPID_PUBLIC_KEY || '';
  const privateKey = env.VAPID_PRIVATE_KEY || '';
  return {
    enabled: Boolean(publicKey && privateKey),
    publicKey,
    privateKey,
    subject: env.VAPID_SUBJECT || 'mailto:kinderguard@localhost',
  };
};

let configuredFor = '';
const ensureConfigured = () => {
  const cfg = pushConfig();
  if (!cfg.enabled) return false;
  const signature = `${cfg.publicKey}:${cfg.privateKey}`;
  if (configuredFor !== signature) {
    webpush.setVapidDetails(cfg.subject, cfg.publicKey, cfg.privateKey);
    configuredFor = signature;
  }
  return true;
};

// High urgency maps to FCM high priority, so Android delivers immediately even
// from Doze/battery saving (normal priority was seen deferred until the device
// woke). One hour of retries is plenty for alerts that go stale quickly.
const SEND_OPTIONS = { TTL: 3600, urgency: 'high' };
const defaultSend = (subscription, body) => webpush.sendNotification(subscription, body, SEND_OPTIONS);

// Sends one payload to every subscription of the given users. Dead endpoints
// (404/410 from the push service) are unsubscribed so they stop failing.
// `send` is injectable for tests; when omitted, real VAPID config is required.
export const pushToUsers = async (userIds, payload, send) => {
  const sender = send || (ensureConfigured() ? defaultSend : null);
  if (!sender) return { attempted: 0, sent: 0 };
  const ids = (Array.isArray(userIds) ? userIds : [userIds]).filter(Boolean);
  if (!ids.length) return { attempted: 0, sent: 0 };
  const subs = await PushSubscription.find({ userId: { $in: ids } });
  const body = JSON.stringify(payload);
  let sent = 0;
  for (const sub of subs) {
    try {
      await sender({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } }, body);
      sent += 1;
    } catch (error) {
      // Without this log a send that the push service rejects (or a registration
      // it invalidated) is invisible: the client only sees the delivered count.
      const statusCode = error?.statusCode || 0;
      logger.warn(`push send failed for user ${sub.userId}: status ${statusCode || 'n/a'} - ${String(error?.message || error).slice(0, 150)}`);
      if (statusCode === 404 || statusCode === 410) {
        await PushSubscription.deleteOne({ _id: sub._id });
        logger.info(`push subscription removed as dead for user ${sub.userId}`);
      }
    }
  }
  return { attempted: subs.length, sent };
};
