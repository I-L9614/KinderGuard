// @vitest-environment jsdom
// Header refresh button: reloads all lists from the server without losing the
// current page, an open modal form, or text typed into the page's fields, and
// ignores extra clicks while a refresh is already running.
import { describe, it, expect, vi } from 'vitest';

let me; let requested; let pending;
const stub = (url) => {
  const p = String(url).split('?')[0];
  if (p === '/api/auth/refresh') return { token: `h.${btoa(JSON.stringify({ id: me?._id })).replace(/=+$/, '')}.s` };
  if (p === '/api/users/me') return me;
  if (p === '/api/branches') return [{ _id: 'b1', name: 'גן א', address: '' }];
  if (p === '/api/license-types') return [];
  if (['/api/licenses', '/api/notifications', '/api/tasks', '/api/users'].includes(p)) return [];
  throw new Error('unstubbed endpoint: ' + p);
};
const flush = () => new Promise((r) => setTimeout(r, 50));
const boot = async (user) => {
  me = user; requested = []; pending = null; vi.resetModules();
  document.body.innerHTML = '<div class="app-shell"><header class="topbar"><div class="brand"><div class="brand-mark"></div><div><h1>KinderGuard</h1><p></p></div></div><div id="update-slot"></div><div id="header-actions"></div></header><main id="app" class="content"></main><footer class="footer"></footer></div>';
  Element.prototype.scrollIntoView = vi.fn(); window.scrollTo = vi.fn();
  global.fetch = vi.fn(async (url, options = {}) => {
    requested.push(String(url).split('?')[0]);
    if (pending) await pending;
    try { const d = stub(url, options); return { ok: true, status: 200, json: async () => d, text: async () => JSON.stringify(d) }; }
    catch (e) { if (e.status) { return { ok: false, status: e.status, text: async () => JSON.stringify({ message: e.message }) }; } throw e; }
  });
  window.electronAPI = { getUpdateState: async () => ({ status: 'idle' }), checkForUpdates: async () => ({}), downloadUpdate: async () => ({}), installUpdate: async () => ({}), reportUpdateGuard: () => {}, onUpdateStatus: () => {}, onNotificationRefresh: () => {}, onLog: () => {}, notify: vi.fn(async () => true), checkLicensesNow: async () => ({}), onOpenAlert: () => {} };
  localStorage.clear(); sessionStorage.clear();
  await import('../frontend/main.js'); await flush();
};
const meCalls = () => requested.filter((u) => u === '/api/users/me').length;

describe('header refresh button', () => {
  it('shows in the top bar for an admin and reloads every list in place', async () => {
    await boot({ _id: 'admin1', name: 'רותי', role: 'Admin' });
    expect(meCalls()).toBe(1);
    const button = document.getElementById('refreshData');
    expect(button).toBeTruthy();
    button.click(); await flush();
    expect(meCalls()).toBe(2);
    expect(requested.filter((u) => u === '/api/tasks').length).toBe(2);
    expect(document.querySelector('.toast-success')?.textContent).toContain('הנתונים רועננו');
  });

  it('shows for a branch manager too', async () => {
    await boot({ _id: 'mgr1', name: 'דנה', role: 'Manager', accessibleBranches: ['b1'] });
    expect(document.getElementById('refreshData')).toBeTruthy();
  });

  it('keeps the current page and an open modal form with its typed values', async () => {
    await boot({ _id: 'admin1', name: 'רותי', role: 'Admin' });
    document.querySelector('[data-page="tasks"]').click(); await flush();
    document.getElementById('newTask').click(); await flush();
    const form = document.getElementById('taskForm');
    form.elements.title.value = 'משימה באמצע כתיבה';
    document.getElementById('refreshData').click(); await flush();
    expect(meCalls()).toBe(2);
    expect(document.querySelector('#nav-drawer [data-page].selected')?.dataset.page).toBe('tasks');
    const openForm = document.getElementById('taskForm');
    expect(openForm).toBeTruthy();
    expect(openForm.elements.title.value).toBe('משימה באמצע כתיבה');
  });

  it('keeps text typed into page fields (branch search)', async () => {
    await boot({ _id: 'admin1', name: 'רותי', role: 'Admin' });
    const search = document.getElementById('branchSearch');
    search.value = 'אופקים';
    search.dispatchEvent(new Event('input'));
    document.getElementById('refreshData').click(); await flush();
    expect(document.getElementById('branchSearch')?.value).toBe('אופקים');
  });

  it('ignores a second click while a refresh is still running', async () => {
    await boot({ _id: 'admin1', name: 'רותי', role: 'Admin' });
    let release;
    pending = new Promise((r) => { release = r; });
    document.getElementById('refreshData').click();
    document.getElementById('refreshData').click();
    release(); await flush();
    expect(meCalls()).toBe(2);
  });
});
