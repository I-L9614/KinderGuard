// @vitest-environment jsdom
// AI page: visible only with aiEnabled, sends the prompt, shows the reply, and
// shows a friendly error when the server refuses.
import { describe, it, expect, vi } from 'vitest';

let me; let askImpl; let routeAnswer = 'chat'; const calls = [];
const stub = (url, options) => {
  const p = String(url).split('?')[0];
  if (p === '/api/auth/refresh') return { token: `h.${btoa(JSON.stringify({ id: me?._id })).replace(/=+$/, '')}.s` };
  if (p === '/api/users/me') return me;
  if (['/api/branches', '/api/licenses', '/api/notifications', '/api/tasks', '/api/license-types', '/api/users'].includes(p)) return [];
  if (p === '/api/ai/ask') return askImpl(options);
  if (p === '/api/ai/agreements/propose') { calls.push(['agr', options.body]); return { summary: '', actions: [{ type: 'update_agreement', domain: 'agreement', proposalId: 'pa1', sensitive: true, agreementId: 'a1', branchName: 'מרכז שפירא', authorityName: 'מ.א שפיר', version: 'v', effect: { beforeFrequency: 'monthly', afterFrequency: 'monthly', before: 2000, after: 20000 }, current: { monthlyAmount: 2000, frequency: 'monthly', paymentMethod: 'cheque', firstDueDate: '2026-01-01' }, changes: { monthlyAmount: 20000 } }], branches: [] }; }
  if (p === '/api/ai/route') { calls.push(['route', options.body]); return { mode: routeAnswer }; }
  throw new Error('unstubbed endpoint: ' + p);
};
const flush = () => new Promise((r) => setTimeout(r, 50));
const boot = async (user) => {
  me = user; vi.resetModules();
  document.body.innerHTML = '<div class="app-shell"><header class="topbar"><div class="brand"><div class="brand-mark"></div><div><h1>KinderGuard</h1><p></p></div></div><div id="update-slot"></div><div id="header-actions"></div></header><main id="app" class="content"></main><footer class="footer"></footer></div>';
  Element.prototype.scrollIntoView = vi.fn(); window.scrollTo = vi.fn();
  global.fetch = vi.fn(async (url, options = {}) => {
    try { const d = stub(url, options); return { ok: true, status: 200, json: async () => d, text: async () => JSON.stringify(d) }; }
    catch (e) { if (e.status) { return { ok: false, status: e.status, text: async () => JSON.stringify({ message: e.message }) }; } throw e; }
  });
  window.electronAPI = { getUpdateState: async () => ({ status: 'idle' }), checkForUpdates: async () => ({}), downloadUpdate: async () => ({}), installUpdate: async () => ({}), reportUpdateGuard: () => {}, onUpdateStatus: () => {}, onNotificationRefresh: () => {}, onLog: () => {}, notify: vi.fn(async () => true), checkLicensesNow: async () => ({}), onOpenAlert: () => {} };
  localStorage.clear(); sessionStorage.clear();
  await import('../frontend/main.js'); await flush();
};

describe('AI automatic routing (one chat, no mode switch)', () => {
  const sendText = async (t) => { document.querySelector('#aiForm textarea').value = t; document.getElementById('aiForm').dispatchEvent(new Event('submit', { cancelable: true })); await flush(); };
  it('a rent amount request shows the approval card inline in the same chat, without touching the mode', async () => {
    askImpl = () => ({ text: 'x' }); calls.length = 0;
    await boot({ _id: 'u1', name: 'א', role: 'Admin', aiEnabled: true });
    document.querySelector('[data-page="ai"]').click(); await flush();
    await sendText('תחליף את הסכום של השכירות במעון מרכז שפירא תחת רשות מ.א שפיר מ 2000 ל 20,000');
    expect(calls.find((c) => c[0] === 'agr')).toBeTruthy();
    expect(JSON.parse(calls.find((c) => c[0] === 'agr')[1]).prompt).toContain('מרכז שפירא');
    expect(global.fetch.mock.calls.some((c) => String(c[0]) === '/api/ai/ask')).toBe(false);
    const log = document.getElementById('aiLog').textContent;
    expect(log).toContain('זוהה: הסכמי שכירות');
    expect(document.querySelector('[data-confirm]')).not.toBeNull();
    expect(document.querySelector('[data-aimode="chat"]').className).toContain('on');
  });
  it('typing "מאושר" never reaches the server and points to the card', async () => {
    askImpl = () => ({ text: 'x' }); calls.length = 0;
    await boot({ _id: 'u1', name: 'א', role: 'Admin', aiEnabled: true });
    document.querySelector('[data-page="ai"]').click(); await flush();
    await sendText('תחליף את הסכום של השכירות במעון מרכז שפירא מ 2000 ל 20,000');
    global.fetch.mockClear();
    await sendText('מאושר');
    expect(global.fetch.mock.calls.length).toBe(0);
    expect(document.getElementById('aiLog').textContent).toContain('אישור ושמירה');
  });
  it('an unclear request asks the classifier and follows only a listed answer', async () => {
    askImpl = () => ({ text: 'x' }); calls.length = 0; routeAnswer = 'agreements'; // not a candidate: must be ignored
    await boot({ _id: 'u1', name: 'א', role: 'Admin', aiEnabled: true });
    document.querySelector('[data-page="ai"]').click(); await flush();
    await sendText('תעדכן את האישור של המשתמש');
    expect(calls.some((c) => c[0] === 'route')).toBe(true); expect(calls.some((c) => c[0] === 'agr')).toBe(false); expect(global.fetch.mock.calls.some((c) => String(c[0]) === '/api/ai/ask')).toBe(true);
    routeAnswer = 'chat';
  });
  it('a plain question goes to the chat endpoint with earlier messages as context', async () => {
    askImpl = () => ({ text: 'תשובה' }); calls.length = 0;
    await boot({ _id: 'u1', name: 'א', role: 'Admin', aiEnabled: true });
    document.querySelector('[data-page="ai"]').click(); await flush();
    await sendText('שלום מה שלומך'); await sendText('ספר לי עוד');
    const asks = global.fetch.mock.calls.filter((c) => String(c[0]) === '/api/ai/ask');
    expect(JSON.parse(asks[1][1].body).history.length).toBe(2);
  });
});
