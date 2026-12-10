/**
 * PIN login with signed bearer tokens. Roles: dispatcher, driver, admin (admin passes every check).
 *
 *   AUTH_ENABLED=true            enforce logins (docker-compose turns this on)
 *   DISPATCHER_PIN / DRIVER_PIN / ADMIN_PIN   role PINs (defaults below are for demos only)
 *   AUTH_SECRET                  token signing key (random per boot if unset: restart = re-login)
 *
 * When AUTH_ENABLED is not "true" every guard passes, so tests and quick local runs need no login.
 * Drivers log in to one unit; a driver token can only read and update that unit's jobs.
 */
import crypto from 'node:crypto';

const ROLES = ['dispatcher', 'driver', 'admin'];
const TOKEN_TTL_MS = 12 * 60 * 60 * 1000; // one shift
const DEFAULT_PINS = { dispatcher: '1122', driver: '3344', admin: '9900' };

let secret = process.env.AUTH_SECRET || crypto.randomBytes(32).toString('hex');
const attempts = new Map(); // ip -> { count, resetAt }

export function authEnabled(env = process.env) {
  return String(env.AUTH_ENABLED || '').toLowerCase() === 'true';
}

function pinFor(role, env = process.env) {
  return String(env[`${role.toUpperCase()}_PIN`] || DEFAULT_PINS[role]);
}

const b64 = (buf) => Buffer.from(buf).toString('base64url');
const sign = (payload) => crypto.createHmac('sha256', secret).update(payload).digest('base64url');

export function issueToken(user) {
  const payload = b64(JSON.stringify({ ...user, exp: Date.now() + TOKEN_TTL_MS }));
  return `${payload}.${sign(payload)}`;
}

export function verifyToken(token) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  const expected = sign(payload);
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const user = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!user.exp || user.exp < Date.now() || !ROLES.includes(user.role)) return null;
    return user;
  } catch {
    return null;
  }
}

function tokenFrom(req) {
  const h = req.headers?.authorization || '';
  return h.startsWith('Bearer ') ? h.slice(7) : null;
}

/** Attaches req.user when a valid token is present (never rejects). */
export function attachUser(req, _res, next) {
  req.user = verifyToken(tokenFrom(req));
  next();
}

/** Express guard: passes if auth is off, or the user has one of the roles (admin always passes). */
export function requireRole(...roles) {
  return (req, res, next) => {
    if (!authEnabled()) return next();
    const user = req.user || verifyToken(tokenFrom(req));
    if (!user) return res.status(401).json({ error: 'Login required.', loginRequired: true });
    if (user.role !== 'admin' && !roles.includes(user.role)) {
      return res.status(403).json({ error: `This action needs the ${roles.join(' or ')} role.` });
    }
    req.user = user;
    return next();
  };
}

function rateLimited(ip) {
  const now = Date.now();
  const a = attempts.get(ip);
  if (!a || a.resetAt < now) {
    attempts.set(ip, { count: 1, resetAt: now + 60_000 });
    return false;
  }
  a.count += 1;
  return a.count > 10;
}

export function registerAuthRoutes(app, { unitIds = [] } = {}) {
  app.get('/api/auth/me', attachUser, (req, res) => {
    res.json({ enabled: authEnabled(), user: req.user || null });
  });

  app.post('/api/auth/login', (req, res) => {
    if (rateLimited(req.ip || 'unknown')) {
      return res.status(429).json({ error: 'Too many attempts. Wait a minute and try again.' });
    }
    const { role, pin, name, unitId } = req.body || {};
    if (!ROLES.includes(role)) return res.status(400).json({ error: 'Unknown role.' });
    const given = String(pin ?? '');
    const expected = pinFor(role);
    const ok = given.length === expected.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
    if (!ok) return res.status(401).json({ error: 'Wrong PIN.' });
    if (role === 'driver' && !unitIds.includes(unitId)) {
      return res.status(400).json({ error: 'Pick your ambulance unit.' });
    }
    const user = {
      role,
      name: String(name || (role === 'driver' ? unitId : role)).trim().slice(0, 40) || role,
      ...(role === 'driver' ? { unitId } : {}),
    };
    return res.json({ token: issueToken(user), user });
  });
}

/** Test helper: reset rate limits and (optionally) the signing secret. */
export function resetAuth(newSecret) {
  attempts.clear();
  if (newSecret) secret = newSecret;
}
