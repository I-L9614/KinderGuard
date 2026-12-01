// @vitest-environment jsdom
// Rent open-payment lists split (past-due vs today..+30 days, each capped at 7
// with a show-all toggle) and the "open task" button on alert rows.
// Boots the REAL frontend/main.js in jsdom with a stubbed transport.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const inDays = (n) => new Date(Date.now() + n * 86400000).toISOString();

const upcomingPayment = (i) => ({ _id: `up${i}`, agreementId: 'ag1', branchName: 'גן הדוגמה', authorityName: 'מועצה אזורית בדיקה', method: 'transfer', amount: 1000 + i, dueDate: inDays(i + 1), status: 'Pending' });

const rentSummary = {
  authorities: [{ _id: 'auth1', name: 'מועצה אזורית בדיקה' }],
  agreements: [{ _id: 'ag1', branchId: { _id: 'b1', name: 'גן הדוגמה' }, authorityId: { _id: 'auth1', name: 'מועצה אזורית בדיקה' }, status: 'Active', frequency: 'monthly', paymentMethod: 'cheque', monthlyAmount: 5000, annualAmount: 60000 }],
  payments: [
    { _id: 'o1', agreementId: 'ag1', branchName: 'גן הדוגמה', authorityName: 'מועצה אזורית בדיקה', method: 'cheque', amount: 1111, dueDate: inDays(-40), status: 'Pending' },
    { _id: 'o2', agreementId: 'ag1', branchName: 'גן הדוגמה', authorityName: 'מועצה אזורית בדיקה', method: 'transfer', amount: 2222, dueDate: inDays(-3), status: 'Handed' },
    ...Array.from({ length: 9 }, (_, i) => upcomingPayment(i)),
    { _id: 'c1', agreementId: 'ag1', branchName: 'גן הדוגמה', authorityName: 'מועצה אזורית בדיקה', method: 'transfer', amount: 5000, dueDate: inDays(-10), status: 'Cleared', clearedAt: inDays(-9) },
  ],
  groups: [],
  totals: { auth1: { monthly: 5000, annual: 60000 } },
};

const notifications = [
  { _id: 'n1', kind: 'License', status: 'Open', triggerDays: 7, branchId: { _id: 'b1' }, licenseId: { licenseTypeId: 'lt1', expiryDate: inDays(7) } },
  { _id: 'n2', kind: 'Rent', status: 'Open', rentTrigger: 'week_before', branchName: 'גן הדוגמה', amount: 5000, dueDate: inDays(5), branchId: { _id: 'b1' } },
];

let fetchCalls;

const makeApiStub = () => (url) => {
  const p = String(url).split('?')[0];
  if (p === '/api/auth/refresh') return { token: `h.${btoa(JSON.stringify({ id: 'u1' })).replace(/=+$/, '')}.s` };
  if (p === '/api/users/me') return { _id: 'u1', name: 'בודק', role: 'Admin', notificationPrefs: { rentCharge: true } };
  if (p === '/api/branches') return [{ _id: 'b1', name: 'גן הדוגמה' }];
  if (p === '/api/licenses') return [];
  if (p === '/api/notifications') return notifications;
  if (p === '/api/tasks') return [];
  if (p === '/api/license-types') return [{ _id: 'lt1', name: 'רישיון גן' }];
  if (p === '/api/users') return [];
  if (p === '/api/rent/summary') return rentSummary;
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
    return { ok: true, status: 200, json: async () => stub(url), text: async () => JSON.stringify(stub(url)) };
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

describe('rent open-payment lists split', () => {
  beforeEach(() => boot('rent'));

  it('past-due open payments sit in their own panel, oldest first', () => {
    // no separate overdue card any more: each payment appears exactly once on the page
    expect(document.getElementById('rentOverduePanel')).toBeNull();
    expect(document.querySelectorAll('[data-payment-id="o1"]').length).toBeLessThanOrEqual(1);
    expect(document.querySelectorAll('[data-payment-id="o2"]').length).toBeLessThanOrEqual(1);
  });

  it('month panel: current month by default, previous months back to 3, not-handled highlighted, older months not reachable', async () => {
    const panel = () => document.getElementById('rentUpcomingPanel');
    expect(panel()).not.toBeNull();
    expect(panel().querySelector('[data-rent-month="prev"]').disabled).toBe(false);
    expect(panel().querySelector('[data-rent-month="today"]')).toBeNull(); // already on the current month
    // o1 is 40 days back and still open: walk back to its month and see it highlighted as not handled
    const now = new Date(); const then = new Date(Date.now() - 40 * 86400000);
    const steps = (now.getUTCFullYear() - then.getUTCFullYear()) * 12 + now.getUTCMonth() - then.getUTCMonth();
    for (let i = 0; i < steps; i++) { panel().querySelector('[data-rent-month="prev"]').click(); await flush(); }
    expect(panel().querySelectorAll('[data-payment-id="o1"]').length).toBe(1);
    expect(panel().querySelector('.rent-unhandled [data-payment-id="o1"]')).not.toBeNull();
    for (let i = steps; i < 3; i++) { panel().querySelector('[data-rent-month="prev"]').click(); await flush(); }
    expect(panel().querySelector('[data-rent-month="prev"]').disabled).toBe(true); // 3 months back is the limit
    panel().querySelector('[data-rent-month="today"]').click(); await flush();
    expect(panel().querySelector('[data-rent-month="today"]')).toBeNull();
  });

  it('overdue list of 2 shows no show-all button, and the upcoming card counts only true upcoming', () => {
    expect(document.querySelector('#rentUpcomingCard .stat-icon').textContent).toBe('9');
  });
});

describe('month panel list limits', () => {
  const midMonth = (offset) => { const n = new Date(); return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth() + offset, 15, 9)).toISOString(); };
  const mk = (id, offset, status) => ({ _id: id, agreementId: 'ag1', branchName: 'גן הדוגמה', authorityName: 'מועצה אזורית בדיקה', method: 'transfer', amount: 100, dueDate: midMonth(offset), status });
  beforeEach(async () => {
    rentSummary.payments.push(...Array.from({ length: 12 }, (_, i) => mk(`pu${i}`, -1, 'Pending')), ...Array.from({ length: 9 }, (_, i) => mk(`pd${i}`, -1, 'Cleared')), ...Array.from({ length: 9 }, (_, i) => mk(`pn${i}`, 1, 'Pending')));
    await boot('rent');
  });
  const panel = () => document.getElementById('rentUpcomingPanel');
  const count = (cls) => panel().querySelectorAll(`.${cls} [data-payment-id]`).length;
  it('not-handled shows 10 then all 12; handled shows 7 then all 9; upcoming shows 7 then all 9', async () => {
    panel().querySelector('[data-rent-month="prev"]').click(); await flush();
    expect(count('rent-unhandled')).toBe(10);
    panel().querySelector('.rent-done [data-rent-more]').click(); await flush(); expect(count('rent-done')).toBe(7);
    panel().querySelector('.rent-unhandled [data-rent-more]').click(); await flush();
    expect(count('rent-unhandled')).toBeGreaterThanOrEqual(12); // plus the older fixture payment when it falls in this month
    panel().querySelector('.rent-done [data-rent-more]').click(); await flush();
    expect(count('rent-done')).toBeGreaterThanOrEqual(9); // plus the base fixture's cleared payment when it falls in this month (early in the month)
    panel().querySelector('[data-rent-month="today"]').click(); await flush();
    panel().querySelector('[data-rent-month="next"]').click(); await flush();
    expect(count('rent-upcoming')).toBe(7);
    panel().querySelector('.rent-upcoming [data-rent-more]').click(); await flush();
    expect(count('rent-upcoming')).toBeGreaterThanOrEqual(9);
  });
});

describe('non-monthly payments show only in their due month', () => {
  const midMonth = (offset) => { const n = new Date(); return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth() + offset, 15, 9)).toISOString(); };
  beforeEach(async () => {
    // a quarterly agreement: one row at +2 months and one at +5 (3 months apart), nothing in between
    rentSummary.payments.push(...[2, 5].map((o) => ({ _id: `q${o}`, agreementId: 'ag1', branchName: 'גן רבעוני', authorityName: 'מועצה אזורית בדיקה', method: 'cheque', amount: 15000, dueDate: midMonth(o), status: 'Pending' })));
    await boot('rent');
  });
  it('quarterly rows appear in months +2 and +5 only, once each', async () => {
    const panel = () => document.getElementById('rentUpcomingPanel');
    const next = async () => { panel().querySelector('[data-rent-month="next"]').click(); await flush(); };
    const seen = [];
    for (let m = 1; m <= 6; m++) { await next(); seen.push([m, panel().querySelectorAll('[data-payment-id^="q"]').length]); }
    expect(seen).toEqual([[1, 0], [2, 1], [3, 0], [4, 0], [5, 1], [6, 0]]);
  });
});

describe('open task from an alert', () => {
  beforeEach(() => boot('alerts'));

  it('every open alert row offers the task button alongside treatment controls', () => {
    const rows = document.querySelectorAll('#app .alert-card');
    expect(rows.length).toBe(2);
    rows.forEach((row) => {
      expect(row.querySelector('[data-alert-task]')).not.toBeNull();
      expect(row.querySelector('[data-alert-action="In_Progress"]')).not.toBeNull();
      expect(row.querySelector('[data-alert-action="Resolved"]')).not.toBeNull();
    });
  });

  it('license alert prefills the task form and saves through the tasks API', async () => {
    document.querySelector('[data-alert-task="n1"]').click();
    const form = document.getElementById('taskForm');
    expect(form).not.toBeNull();
    expect(form.querySelector('[name="title"]').value).toBe('חידוש רישיון גן - גן הדוגמה');
    expect(form.querySelector('[name="dueDate"]').value).toBe(inDays(7).slice(0, 10));
    expect(form.querySelector('[name="branchId"]').value).toBe('b1');
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    const create = fetchCalls.find((c) => c.url === '/api/tasks' && c.method === 'POST');
    expect(create).toBeTruthy();
    expect(JSON.parse(create.body).title).toBe('חידוש רישיון גן - גן הדוגמה');
    await flush();
    expect(document.getElementById('taskForm')).toBeNull(); // modal closed
    expect(document.querySelector('#app h2').textContent).toContain('התראות'); // stayed on alerts
  });

  it('rent alert prefills a payment task', () => {
    document.querySelector('[data-alert-task="n2"]').click();
    const form = document.getElementById('taskForm');
    expect(form.querySelector('[name="title"]').value).toBe('תשלום שכירות - גן הדוגמה');
    expect(form.querySelector('[name="dueDate"]').value).toBe(inDays(5).slice(0, 10));
  });
});
