// @vitest-environment jsdom
// Settings screen: per-user choice of notifications (tasks / approvals / rent).
import { describe, it, expect, vi } from 'vitest';

const inDays = (n) => new Date(Date.now() + n * 86400000).toISOString();
let me; let notifications; let putCalls; let fetchCalls;
const makeApiStub = () => (url, options = {}) => {
  const p = String(url).split('?')[0];
  if (p === '/api/auth/refresh') return { token: `h.${btoa(JSON.stringify({ id: 'u1' })).replace(/=+$/, '')}.s` };
  if (p === '/api/users/me/notification-prefs') { const b = JSON.parse(options.body); putCalls.push(b); me.notificationPrefs = { ...me.notificationPrefs, ...b }; return { notificationPrefs: me.notificationPrefs }; }
  if (p === '/api/users/me') return me;
  if (p === '/api/branches') return [{ _id: 'b1', name: 'גן הדוגמה' }];
  if (p === '/api/licenses') return [];
  if (p === '/api/notifications') return notifications.filter((n) => (n.kind === 'Rent' ? me.notificationPrefs.rentCharge : me.notificationPrefs.approvals));
  if (p === '/api/tasks') return [];
  if (p === '/api/license-types') return [{ _id: 'lt1', name: 'רישיון גן' }];
  if (p === '/api/users') return [];
  return {};
};
const flush = () => new Promise((r) => setTimeout(r, 50));

const boot = async (page) => {
  vi.resetModules();
  document.body.innerHTML = `
    <div class="app-shell">
      <header class="topbar">
        <div class="brand"><div class="brand-mark"></div><div><h1>KinderGuard</h1><p></p></div></div>
        <div id="update-slot"></div>
        <div id="header-actions"></div>
      </header>
      <main id="app" class="content"></main>
      <footer class="footer"></footer>
    </div>`;
  Element.prototype.scrollIntoView = vi.fn();
  window.scrollTo = vi.fn();
  const stub = makeApiStub();
  fetchCalls = [];
  global.fetch = vi.fn(async (url, options = {}) => {
    fetchCalls.push({ url: String(url), method: options.method || 'GET', body: options.body });
    return { ok: true, status: 200, json: async () => stub(url, options), text: async () => JSON.stringify(stub(url, options)) };
  });
  window.electronAPI = {
    getUpdateState: async () => ({ status: 'idle' }),
    checkForUpdates: async () => ({ status: 'idle' }),
    downloadUpdate: async () => ({ status: 'idle' }),
    installUpdate: async () => ({ installed: true }),
    reportUpdateGuard: () => {},
    onUpdateStatus: () => {},
    onNotificationRefresh: () => {},
    onLog: () => {},
    notify: vi.fn(async () => true),
    checkLicensesNow: async () => ({}),
    onOpenAlert: () => {},
  };
  localStorage.clear();
  sessionStorage.clear();
  await import('../frontend/main.js');
  await flush();
  document.querySelector(`[data-page="${page}"]`).click();
  await flush();
};


const setup = (role, prefs) => {
  putCalls = [];
  me = { _id: 'u1', name: 'בודק', role, notificationPrefs: prefs };
  notifications = [
    { _id: 'n1', kind: 'License', status: 'Open', triggerDays: 7, branchId: { _id: 'b1' }, licenseId: { licenseTypeId: 'lt1', expiryDate: inDays(7) } },
    { _id: 'n2', kind: 'Rent', status: 'Open', rentTrigger: 'day_before_due', branchName: 'גן הדוגמה', amount: 5000, dueDate: inDays(1), branchId: { _id: 'b1' } },
  ];
};
const badge = () => document.querySelector('[data-page="alerts"] .nav-count')?.textContent || '';

describe('settings: notification choice', () => {
  it('admin sees the switches reflecting saved choice, saves each change and the alerts badge follows', async () => {
    setup('Admin', { tasks: true, approvals: true, rentCharge: true, rentEnd: true, rentOverdue: true });
    await boot('settings');
    const boxes = [...document.querySelectorAll('#notifPrefs input[data-pref]')];
    expect(boxes.map((b) => b.dataset.pref)).toEqual(['tasks', 'approvals', 'rentCharge', 'rentEnd', 'rentOverdue']);
    expect(boxes.every((b) => b.checked)).toBe(true);
    expect(badge()).toBe('2');
    const rent = document.querySelector('input[data-pref="rentCharge"]');
    rent.checked = false; rent.dispatchEvent(new Event('change')); await flush();
    expect(putCalls).toEqual([{ rentCharge: false }]);
    expect(badge()).toBe('1');
    const appr = document.querySelector('input[data-pref="approvals"]');
    appr.checked = false; appr.dispatchEvent(new Event('change')); await flush();
    expect(badge()).toBe('');
    appr.checked = true; appr.dispatchEvent(new Event('change')); await flush();
    expect(badge()).toBe('1');
  });
  it('shows a saved choice on load (none selected)', async () => {
    setup('Admin', { tasks: false, approvals: false, rentCharge: false, rentEnd: false, rentOverdue: false });
    await boot('settings');
    expect([...document.querySelectorAll('#notifPrefs input[data-pref]')].every((b) => !b.checked)).toBe(true);
    expect(badge()).toBe('');
  });
  it('a branch user gets a small settings screen with only the tasks choice', async () => {
    setup('Manager', { tasks: true, approvals: true, rentCharge: true, rentEnd: true, rentOverdue: true });
    await boot('settings');
    expect([...document.querySelectorAll('#notifPrefs input[data-pref]')].map((b) => b.dataset.pref)).toEqual(['tasks']);
  });
});
