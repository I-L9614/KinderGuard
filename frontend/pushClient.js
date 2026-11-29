// Phone push (web push) client wiring for the browser/PWA/TWA shell.
// Pure helpers stay DOM-free for unit tests; setupPhonePush does the wiring.

export const pushSupported = (env = globalThis) => Boolean(
  env.navigator?.serviceWorker && env.PushManager && env.Notification,
);

export const urlBase64ToUint8Array = (base64String) => {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
};

// The Android shell (TWA) carries its version in the start URL so the site
// can tell it when a newer shell APK exists. Content updates never need it:
// the shell always shows the live site.
export const androidShellInfo = (search) => {
  const params = new URLSearchParams(search || '');
  if (params.get('shell') !== 'android') return null;
  return { shell: 'android', version: Number(params.get('shellv') || 0) || 0 };
};

export const shellUpdateAvailable = (current, latest) => (
  Number.isFinite(current) && Number.isFinite(latest) && latest > current
);

export const registerServiceWorker = () => {
  if (!('serviceWorker' in navigator)) return Promise.resolve(null);
  return navigator.serviceWorker.register('service-worker.js').catch(() => null);
};

// The sync decision, kept pure for unit tests. A live push registration wins
// over the permission read: the Android shell (TWA) can report 'default'
// while a working subscription exists, and re-registering that subscription
// with the server on every load is what keeps phone pushes alive.
export const pushSyncPlan = ({ supported, permission, serverEnabled, hasExisting }) => {
  if (!supported) return 'unsupported';
  if (permission === 'denied') return 'denied';
  if (!serverEnabled) return 'disabled';
  if (!hasExisting && permission !== 'granted') return 'prompt';
  return 'sync';
};

// Subscribes this device and registers it with the server. Silent when the
// permission was already granted; never prompts by itself - prompting is the
// banner's job, because a permission dialog without context gets denied.
export const syncPushSubscription = async (api) => {
  const supported = pushSupported();
  const permission = supported ? Notification.permission : 'default';
  let key = null;
  if (supported && permission !== 'denied') key = await api('/api/push/key');
  let existing = null;
  let registration = null;
  if (supported && permission !== 'denied' && key?.enabled) {
    registration = await registerServiceWorker();
    if (registration) existing = await registration.pushManager.getSubscription();
  }
  const plan = pushSyncPlan({ supported, permission, serverEnabled: Boolean(key?.enabled), hasExisting: Boolean(existing) });
  if (plan !== 'sync') return { status: plan };
  if (!registration) return { status: 'unsupported' };
  const subscription = existing || await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(key.publicKey),
  });
  await api('/api/push/subscriptions', { method: 'POST', body: JSON.stringify(subscription.toJSON()) });
  return { status: 'subscribed' };
};

// Which tray-notification topics each app screen answers. Opening the screen
// means the alerts were seen, so their tray entries close even untapped.
export const clearTopicsForPage = (page) => ({
  alerts: ['licenses', 'rent', 'alerts'],
  tasks: ['tasks'],
}[page] || []);

// Closes this app's status-bar notifications for the topics of the given
// screen. Silent no-op anywhere the Notifications API is unavailable.
export const clearTopicNotifications = async (page) => {
  const topics = clearTopicsForPage(page);
  if (!topics.length || !('serviceWorker' in navigator)) return;
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration?.getNotifications) return;
    const open = await registration.getNotifications();
    for (const notification of open) {
      if (topics.some((topic) => notification.tag === `topic:${topic}`)) notification.close();
    }
  } catch { /* tray cleanup must never break the app */ }
};

// The banner's enable button: this is the moment the user asked, so here we
// do request the permission.
export const enablePhonePush = async (api) => {
  if (!pushSupported()) return { status: 'unsupported' };
  if (Notification.permission === 'default') {
    try { await Notification.requestPermission(); } catch { /* older browsers */ }
  }
  return syncPushSubscription(api);
};
