// @vitest-environment jsdom
// AI page: visible only with aiEnabled, sends the prompt, shows the reply, and
// shows a friendly error when the server refuses.
import { describe, it, expect, vi } from 'vitest';

let conversationTasks = [];
let me; let askImpl; let routeAnswer = 'chat'; const calls = [];
const stub = (url, options) => {
  const p = String(url).split('?')[0];
  if (p === '/api/auth/refresh') return { token: `h.${btoa(JSON.stringify({ id: me?._id })).replace(/=+$/, '')}.s` };
  if (p === '/api/users/me') return me;
  if (['/api/branches', '/api/licenses', '/api/notifications', '/api/tasks', '/api/license-types', '/api/users'].includes(p)) return [];
  if (p === '/api/ai/tasks/conversation') return { source: 'tasks', tasks: conversationTasks };
  if (p === '/api/ai/tasks/referenced-proposal') { const request = JSON.parse(options.body); calls.push(['ref', request]); return { branches: [], actions: [{ type: 'close_task', taskId: request.id, currentTitle: conversationTasks.find(x => x.id === request.id)?.title, currentStatus: 'To_Do', proposalId: 'fixture' }] }; }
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
  it('asks which task when the reference is ambiguous, then binds the selected row to the proposal', async () => {
    calls.length = 0; conversationTasks = [{id:'x1',title:'בדיקת מים',status:'To_Do',version:'v1'},{id:'x2',title:'בדיקת גז',status:'To_Do',version:'v2'}];
    await boot({_id:'u1',name:'א',role:'Manager',aiEnabled:true});
    document.querySelector('[data-page="ai"]').click(); await flush();
    await sendText('מה נשאר לי לעשות?');
    expect(document.getElementById('aiLog').textContent).toContain('בדיקת מים');
    expect(document.querySelector('[data-task-conv-source]')).not.toBeNull();
    await sendText('תסגור את זה');
    expect(calls).toEqual([]);
    const choices = [...document.querySelectorAll('[data-task-conv-pick]')]; expect(choices).toHaveLength(2);
    choices[1].click(); await flush();
    expect(calls).toEqual([['ref',{id:'x2',version:'v2',action:'close'}]]);
    expect(document.querySelector('[data-confirm]')).not.toBeNull();
    expect(global.fetch.mock.calls.some(([url])=> url.includes('/confirm') || url === '/api/ai/ask')).toBe(false);
  });
  it('a role-aware explanation links to Tasks, and an ordinal after a new topic requests clarification', async () => {
    calls.length = 0; conversationTasks = [{id:'x1',title:'בדיקת מים',status:'To_Do',version:'v1'}];
    await boot({_id:'u1',name:'א',role:'Admin',aiEnabled:true});
    document.querySelector('[data-page="ai"]').click(); await flush();
    await sendText('מה נשאר לי לעשות?'); await sendText('מי יכול להקצות משימות?');
    expect(document.getElementById('aiLog').textContent).toContain('להקצות אותה למשתמשים בחשבון');
    expect([...document.querySelectorAll('[data-task-conv-source]')].at(-1).textContent).toContain('פתיחת מסך משימות');
    await sendText('תסגור את הראשונה');
    expect(calls).toEqual([]);
    expect(document.getElementById('aiLog').textContent).toContain('בחרו משימה לפי השם שלה');
  });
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
  it('after a card is approved, a follow-up question carries the card and its status to the model', async () => {
    askImpl = () => ({ text: 'כן, העדכון בוצע ונשמר.', action: null }); calls.length = 0;
    await boot({ _id: 'u1', name: 'א', role: 'Admin', aiEnabled: true });
    document.querySelector('[data-page="ai"]').click(); await flush();
    await sendText('תחליף את הסכום של השכירות במעון מרכז שפירא תחת רשות מ.א שפיר מ 2000 ל 20,000');
    await sendText('הביצוע בוצע?');
    const ask = global.fetch.mock.calls.filter((c) => String(c[0]) === '/api/ai/ask').pop();
    const body = JSON.parse(ask[1].body);
    expect(body.history.some((h) => h.role === 'assistant' && h.text.includes('[ממתין לאישור]') && h.text.includes('מרכז שפירא'))).toBe(true);
    expect(body.history[0].role).toBe('user'); expect(body.duplicate).toBe(false);
    expect(document.getElementById('aiLog').textContent).toContain('העדכון בוצע ונשמר');
  });
  it('a model action in mid-conversation runs the proposal flow with the rewritten, self-contained request', async () => {
    askImpl = (o) => (JSON.parse(o.body).prompt === 'ועכשיו אותו דבר ל-30,000' ? { text: 'מכין הצעה לאישור', action: { mode: 'agreements', prompt: 'תחליף את הסכום של השכירות במעון מרכז שפירא מ 20,000 ל 30,000' } } : { text: 'x' }); calls.length = 0;
    await boot({ _id: 'u1', name: 'א', role: 'Admin', aiEnabled: true });
    document.querySelector('[data-page="ai"]').click(); await flush();
    await sendText('תחליף את הסכום של השכירות במעון מרכז שפירא תחת רשות מ.א שפיר מ 2000 ל 20,000');
    await sendText('ועכשיו אותו דבר ל-30,000');
    const agr = calls.filter((c) => c[0] === 'agr'); expect(agr.length).toBe(2);
    expect(JSON.parse(agr[1][1]).prompt).toContain('30,000');
    expect(document.getElementById('aiLog').textContent).toContain('מכין הצעה לאישור');
  });
  it('the same request typed again while its card is pending is flagged as a repeat', async () => {
    askImpl = () => ({ text: 'זו בקשה כפולה, ההצעה הקודמת עדיין ממתינה.', action: null }); calls.length = 0;
    await boot({ _id: 'u1', name: 'א', role: 'Admin', aiEnabled: true });
    document.querySelector('[data-page="ai"]').click(); await flush();
    const q = 'תחליף את הסכום של השכירות במעון מרכז שפירא תחת רשות מ.א שפיר מ 2000 ל 20,000';
    await sendText(q); await sendText(q);
    const ask = global.fetch.mock.calls.filter((c) => String(c[0]) === '/api/ai/ask').pop();
    expect(JSON.parse(ask[1].body).duplicate).toBe(true);
    expect(calls.filter((c) => c[0] === 'agr').length).toBe(1);
  });
  it('if the model call fails mid-conversation, a clear request still reaches its flow', async () => {
    askImpl = () => { const e = new Error('x'); e.status = 502; throw e; }; calls.length = 0;
    await boot({ _id: 'u1', name: 'א', role: 'Admin', aiEnabled: true });
    document.querySelector('[data-page="ai"]').click(); await flush();
    await sendText('שלום'); await sendText('תחליף את הסכום של השכירות במעון מרכז שפירא תחת רשות מ.א שפיר מ 2000 ל 20,000');
    expect(calls.filter((c) => c[0] === 'agr').length).toBe(1);
  });
});
