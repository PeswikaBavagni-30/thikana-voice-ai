/**
 * Client session: PIN login, auth header on API calls, and the Socket.IO connection.
 *
 * - When the server has AUTH_ENABLED=true, ensureLogin() shows a PIN screen and keeps the
 *   token in sessionStorage (per browser tab, cleared when the tab closes).
 * - Every same-origin request to /api or /telephony carries the token, so existing fetch()
 *   calls across the app need no changes. A 401 sends the user back to the PIN screen.
 * - connectRealtime() opens one Socket.IO connection; screens subscribe to change signals
 *   and refetch over REST. If the socket drops, screens fall back to slow polling.
 */
import { io } from 'socket.io-client';

const KEY = 'thikana-session';
let session = readSession();
let onUnauthorized = null;

function readSession() {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) || 'null');
  } catch {
    return null;
  }
}

export function currentUser() {
  return session?.user || null;
}

export function logout() {
  sessionStorage.removeItem(KEY);
  session = null;
  window.location.reload();
}

// Add the bearer token to same-origin API calls.
const nativeFetch = window.fetch.bind(window);
window.fetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? input : input?.url || '';
  const sameOriginApi = /^\/(api|telephony)\//.test(url) || url.startsWith(`${location.origin}/api/`);
  if (sameOriginApi && session?.token) {
    const headers = new Headers(init.headers || (typeof input !== 'string' ? input.headers : undefined));
    if (!headers.has('Authorization')) headers.set('Authorization', `Bearer ${session.token}`);
    init = { ...init, headers };
  }
  const res = await nativeFetch(input, init);
  if (res.status === 401 && sameOriginApi && !url.includes('/api/auth/') && onUnauthorized) {
    sessionStorage.removeItem(KEY);
    session = null;
    onUnauthorized();
  }
  return res;
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/**
 * Resolves with the logged-in user (or null when the server does not require login).
 * @param {{ role: 'dispatcher'|'driver', units?: Array<{id,label}>, title: string }} opts
 */
export async function ensureLogin({ role, units = [], title }) {
  const me = await nativeFetch('/api/auth/me', {
    headers: session?.token ? { Authorization: `Bearer ${session.token}` } : {},
  }).then((r) => r.json()).catch(() => ({ enabled: false }));

  if (!me.enabled) return null;
  if (me.user && (me.user.role === role || me.user.role === 'admin')) {
    onUnauthorized = () => window.location.reload();
    return me.user;
  }
  return showLogin({ role, units, title });
}

function showLogin({ role, units, title }) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'login-overlay';
    overlay.innerHTML = `
      <form class="login-card" autocomplete="off">
        <div class="brand-mark" aria-hidden="true">T</div>
        <h1>${esc(title)}</h1>
        ${role === 'driver'
          ? `<label>Ambulance<select name="unitId" required>${units.map((u) => `<option value="${esc(u.id)}">${esc(u.label)}</option>`).join('')}</select></label>`
          : '<label>Your name<input name="name" maxlength="40" placeholder="e.g. Asha" /></label>'}
        <label>${role === 'driver' ? 'Driver' : role === 'admin' ? 'Admin' : 'Dispatcher'} PIN<input name="pin" type="password" inputmode="numeric" maxlength="12" required autofocus /></label>
        ${role === 'admin' ? '' : '<label class="login-admin"><input type="checkbox" name="admin" /> Log in as admin</label>'}
        <button class="btn btn-primary btn-lg" type="submit">Log in</button>
        <div class="login-err" role="alert"></div>
      </form>`;
    document.body.appendChild(overlay);
    const form = overlay.querySelector('form');
    const errEl = overlay.querySelector('.login-err');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = new FormData(form);
      const body = {
        role: f.get('admin') ? 'admin' : role,
        pin: f.get('pin'),
        name: f.get('name') || undefined,
        unitId: f.get('unitId') || undefined,
      };
      const res = await nativeFetch('/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        errEl.textContent = data.error || 'Login failed.';
        return;
      }
      session = { token: data.token, user: data.user };
      sessionStorage.setItem(KEY, JSON.stringify(session));
      onUnauthorized = () => window.location.reload();
      overlay.remove();
      resolve(data.user);
    });
  });
}

/**
 * Opens the realtime connection.
 * @param {{ role: 'dispatcher'|'driver', unitId?: string, onStatus?: (online:boolean)=>void }} opts
 */
export function connectRealtime({ role, unitId, onStatus } = {}) {
  const socket = io({
    path: '/socket.io',
    transports: ['websocket', 'polling'],
    auth: { token: session?.token, role, unitId },
  });
  // Demo reset (Phase 8): every open screen starts clean.
  socket.on('demo:reset', () => window.location.reload());
  socket.on('connect', () => onStatus?.(true));
  socket.on('disconnect', () => onStatus?.(false));
  socket.on('connect_error', () => onStatus?.(false));
  return socket;
}
