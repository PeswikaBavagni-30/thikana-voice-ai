/**
 * Production safety (Part B). "Production" = NODE_ENV=production, or running on Render.
 *
 * Defaults applied in production (an explicit setting still wins):
 *   AUTH_ENABLED=true     everyone logs in
 *   GEOCODER=auto         offline city list first; only unknown place words go to OpenStreetMap
 *
 * The server refuses to start in production when:
 *   - AUTH_SECRET is missing or shorter than 32 characters (logins would break on every restart)
 *   - a role PIN is missing, is a demo PIN (1122 / 3344 / 9900) or is shorter than 6 digits
 * and warns (but starts) when DATABASE_URL is missing (data would reset on restart).
 *
 * Local runs (npm start on a laptop) are unchanged: no login, memory only.
 */
const DEMO_PINS = new Set(['1122', '3344', '9900']);
const ROLES = ['dispatcher', 'driver', 'admin'];

export function isProduction(env = process.env) {
  return String(env.NODE_ENV).toLowerCase() === 'production' || String(env.RENDER).toLowerCase() === 'true';
}

export function applyProductionDefaults(env = process.env) {
  if (!isProduction(env)) return false;
  if (!String(env.AUTH_ENABLED || '').trim()) env.AUTH_ENABLED = 'true';
  if (!String(env.GEOCODER || '').trim()) env.GEOCODER = 'auto';
  // Render gives the public https address: use it for the phone link / QR codes.
  if (!String(env.PUBLIC_URL || '').trim() && env.RENDER_EXTERNAL_URL) env.PUBLIC_URL = env.RENDER_EXTERNAL_URL;
  return true;
}

/** Problems that make production unsafe. `fatal` stops the server; `warnings` are logged. */
export function checkProductionConfig(env = process.env) {
  const fatal = [];
  const warnings = [];
  if (!isProduction(env)) return { fatal, warnings };

  const authOn = String(env.AUTH_ENABLED || '').toLowerCase() === 'true';
  if (!authOn) warnings.push('AUTH_ENABLED is not "true": anyone with the link can use the console.');
  if (String(env.AUTH_SECRET || '').length < 32) {
    fatal.push('AUTH_SECRET must be set to a random value of at least 32 characters.');
  }
  if (authOn) {
    for (const role of ROLES) {
      const pin = String(env[`${role.toUpperCase()}_PIN`] || '');
      if (!pin) fatal.push(`${role.toUpperCase()}_PIN is not set.`);
      else if (DEMO_PINS.has(pin)) fatal.push(`${role.toUpperCase()}_PIN is a demo PIN; choose your own.`);
      else if (!/^\d{6,}$/.test(pin)) fatal.push(`${role.toUpperCase()}_PIN must be at least 6 digits.`);
    }
  }
  if (!String(env.DATABASE_URL || '').trim()) {
    warnings.push('DATABASE_URL is not set: calls, jobs and the audit log reset on every restart.');
  }
  if (String(env.GEOCODER || '').toLowerCase() === 'auto') {
    warnings.push('GEOCODER=auto: a place name not in the offline list is looked up on OpenStreetMap (place words only). Set GEOCODER=local to keep everything offline.');
  }
  return { fatal, warnings };
}
