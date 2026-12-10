// @vitest-environment jsdom
// Shell-kind memory: the Android shell is detected from the start URL (?shell=android), but a page
// opened from a notification deep link has no shell parameter. The remembered kind (kg_shell_kind)
// keeps such pages on the shell's stored refresh-token copy instead of the unreliable cookie jar.
import { describe, it, expect, vi, afterEach } from 'vitest';

const flush = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const respond = (status, data) => ({ ok: status < 400, status, json: async () => data, text: async () => JSON.stringify(data) });
let refreshBodies = [];
const jwt = (owner, n) => `h.${btoa(JSON.stringify({ id: owner, n })).replace(/=+$/, '')}.s`;

const boot = async ({ url = '/', storedKind = null } = {}) => {
  refreshBodies = [];
  vi.resetModules();
  window.history.replaceState({}, '', url);
  document.body.innerHTML = '<div class="app-shell"><header class="topbar"><div class="brand"><div class="brand-mark"></div><div><h1>KinderGuard</h1><p></p></div></div><div id="update-slot"></div><div id="header-actions"></div></header><main id="app" class="content"></main><footer class="footer"></footer></div>';
  Element.prototype.scrollIntoView = vi.fn(); window.scrollTo = vi.fn();
  delete window.electronAPI;
  global.fetch = vi.fn(async (urlArg, options = {}) => {
    const p = String(urlArg).split('?')[0];
    if (p === '/api/auth/refresh') {
      refreshBodies.push(options.body ? JSON.parse(options.body) : null);
      const tok = jwt('u1', refreshBodies.length);
      return respond(200, { token: tok, ...(refreshBodies.at(-1)?.shell ? { refreshToken: `rt-${refreshBodies.length}` } : {}) });
    }
    const auth = options.headers?.Authorization;
    if (p === '/api/users/me') return auth ? respond(200, { _id: 'u1', name: 'אלפא', role: 'Admin', aiEnabled: false }) : respond(401, { message: 'לא מורשה' });
    if (['/api/branches', '/api/licenses', '/api/notifications', '/api/license-types', '/api/tasks'].includes(p)) return respond(200, []);
    return respond(200, {});
  });
  localStorage.clear(); sessionStorage.clear();
  if (storedKind) localStorage.setItem('kg_shell_kind', storedKind);
  await import('../frontend/main.js'); await flush();
};

afterEach(() => { window.history.replaceState({}, '', '/'); });

describe('remembered shell kind', () => {
  it('plain browser: no shell flag is sent and nothing is remembered', async () => {
    await boot({ url: '/' });
    expect(refreshBodies[0]).toBeNull();
    expect(localStorage.getItem('kg_shell_kind')).toBeNull();
  });

  it('android start URL: the shell flag is sent and the kind is remembered', async () => {
    await boot({ url: '/?shell=android&shellv=3' });
    expect(refreshBodies[0]).toMatchObject({ shell: 'android' });
    expect(localStorage.getItem('kg_shell_kind')).toBe('android');
  });

  it('notification deep link without the parameter still uses the remembered android shell', async () => {
    await boot({ url: '/?page=alerts', storedKind: 'android' });
    expect(refreshBodies[0]).toMatchObject({ shell: 'android' });
    // and the shell keeps its own refresh-token copy, so the next cold start survives a lost cookie
    expect(localStorage.getItem('kg_shell_refresh')).toBe('rt-1');
  });
});
