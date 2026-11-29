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

// Subscribes this device and registers it with the server. Silent when the
// permission was already granted; never prompts by itself - prompting is the
// banner's job, because a permission dialog without context gets denied.
export const syncPushSubscription = async (api) => {
  if (!pushSupported()) return { status: 'unsupported' };
  if (Notification.permission === 'denied') return { status: 'denied' };
  const key = await api('/api/push/key');
  if (!key?.enabled) return { status: 'disabled' };
  if (Notification.permission !== 'granted') return { status: 'prompt' };
  const registration = await registerServiceWorker();
  if (!registration) return { status: 'unsupported' };
  const existing = await registration.pushManager.getSubscription();
  const subscription = existing || await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(key.publicKey),
  });
  await api('/api/push/subscriptions', { method: 'POST', body: JSON.stringify(subscription.toJSON()) });
  return { status: 'subscribed' };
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
