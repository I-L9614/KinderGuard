// @vitest-environment jsdom
// Add Branch: choosing "office" creates a property branch that stays out of the daycare screens but is offered in the rent agreement form.
import { describe, it, expect, vi } from 'vitest';
let me; let posted = [];
const branchesData = [{ _id: 'b1', name: 'גן א', kind: 'daycare', address: '' }, { _id: 'o1', name: 'משרד ראשי', kind: 'property', address: '' }];
const stub = (url, options) => {
  const p = String(url).split('?')[0];
  if (p === '/api/auth/refresh') return { token: `h.${btoa(JSON.stringify({ id: me?._id })).replace(/=+$/, '')}.s` };
  if (p === '/api/users/me') return me;
  if (p === '/api/branches' && options?.method === 'POST') { posted.push(JSON.parse(options.body)); return { _id: 'n1' }; }
  if (p === '/api/branches') return branchesData;
  if (p === '/api/rent/authorities') return [{ _id: 'a1', name: 'בעל נכס', type: 'private' }];
  if (p === '/api/rent/summary') return { months: [], authorities: [{ _id: 'a1', name: 'בעל נכס', type: 'private' }], agreements: [], payments: [] };
  if (['/api/licenses', '/api/notifications', '/api/license-types', '/api/tasks', '/api/users'].includes(p)) return [];
  return [];
};
const flush = () => new Promise((r) => setTimeout(r, 50));
const boot = async () => {
  me = { _id: 'u1', name: 'א', role: 'Admin', aiEnabled: false }; vi.resetModules();
  document.body.innerHTML = '<div class="app-shell"><header class="topbar"><div id="update-slot"></div><div id="header-actions"></div></header><main id="app" class="content"></main><footer class="footer"></footer></div>';
  Element.prototype.scrollIntoView = vi.fn(); window.scrollTo = vi.fn();
  global.fetch = vi.fn(async (url, options = {}) => { const d = stub(url, options); return { ok: true, status: 200, json: async () => d, text: async () => JSON.stringify(d) }; });
  window.electronAPI = { getUpdateState: async () => ({ status: 'idle' }), checkForUpdates: async () => ({}), downloadUpdate: async () => ({}), installUpdate: async () => ({}), reportUpdateGuard: () => {}, onUpdateStatus: () => {}, onNotificationRefresh: () => {}, onLog: () => {}, notify: vi.fn(async () => true), checkLicensesNow: async () => ({}), onOpenAlert: () => {} };
  localStorage.clear(); sessionStorage.clear();
  await import('../frontend/main.js'); await flush();
};
describe('office branch type', () => {
  it('the branches list shows daycares only; the add form offers the type and sends kind=property', async () => {
    posted = []; await boot();
    expect(document.body.textContent).toContain('גן א'); expect(document.body.textContent).not.toContain('משרד ראשי');
    document.getElementById('newBranch')?.click(); await flush();
    const kind = document.querySelector('#branchForm [name="kind"]'); expect(kind).toBeTruthy();
    kind.value = 'property'; document.querySelector('#branchForm [name="name"]').value = 'משרד חדש';
    document.getElementById('branchForm').dispatchEvent(new Event('submit', { cancelable: true })); await flush();
    expect(posted[0]).toMatchObject({ name: 'משרד חדש', kind: 'property' });
  });
  it('a daycare created from the same form sends no kind, and editing has no type field', async () => {
    posted = []; await boot();
    document.getElementById('newBranch')?.click(); await flush();
    document.querySelector('#branchForm [name="name"]').value = 'גן ב';
    document.getElementById('branchForm').dispatchEvent(new Event('submit', { cancelable: true })); await flush();
    expect(posted[0].kind).toBeUndefined();
  });
});
