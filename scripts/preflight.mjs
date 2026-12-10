#!/usr/bin/env node
/**
 * Demo-day preflight: one command that says what will and will not work right now.
 *
 *   npm run preflight            checks config, data, build, keys, and a running server
 *   npm run preflight -- --live  also calls Whisper/Bhashini/Twilio to prove the keys work
 *
 * ✔ ready   ⚠ works with a fallback   ✖ fix before the demo
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envFile = path.join(ROOT, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const env = process.env;
const live = process.argv.includes('--live');
const set = (k) => Boolean(String(env[k] || '').trim()) && !/^(your_|changeme|placeholder|xxx)/i.test(env[k]);
let fails = 0;
const out = (mark, label, note = '') => {
  if (mark === '✖') fails += 1;
  console.log(`  ${mark} ${label.padEnd(30)} ${note}`);
};

console.log('\nThikana preflight\n');

const major = Number(process.versions.node.split('.')[0]);
out(major >= 22 ? '✔' : '✖', 'Node.js', `v${process.versions.node}${major >= 22 ? '' : ' (need 22.9+ for npm start to read .env)'}`);
out(fs.existsSync(path.join(ROOT, 'client/dist/index.html')) ? '✔' : '✖', 'Client built', fs.existsSync(path.join(ROOT, 'client/dist/index.html')) ? 'client/dist' : 'run: cd client && npm run build');

const corridorDir = path.join(ROOT, 'data/corridors');
const corridors = fs.existsSync(corridorDir) ? fs.readdirSync(corridorDir).filter((d) => fs.existsSync(path.join(corridorDir, d, 'road.json'))) : [];
const unreviewed = corridors.filter((d) => {
  try { return !JSON.parse(fs.readFileSync(path.join(corridorDir, d, 'meta.json'), 'utf8')).verified; } catch { return true; }
});
out('✔', 'Roads loaded', `default flyover + ${corridors.length} city corridors`);
if (unreviewed.length) out('⚠', 'Roads not reviewed', `${unreviewed.length} (mark the demo roads reviewed in /admin)`);

const sttKeys = [set('WHISPER_API_KEY') && 'Whisper', set('BHASHINI_USER_ID') && set('BHASHINI_API_KEY') && 'Bhashini'].filter(Boolean);
out(sttKeys.length ? '✔' : '⚠', 'Speech-to-text', sttKeys.length ? sttKeys.join(' + ') : 'no keys: browser speech recognition only (Chrome/Edge)');
out(set('BHASHINI_API_KEY') ? '✔' : '⚠', 'Spoken replies (TTS)', set('BHASHINI_API_KEY') ? 'Bhashini' : 'browser voices only');
out(set('PUBLIC_URL') ? '✔' : '⚠', 'PUBLIC_URL (https)', set('PUBLIC_URL') ? env.PUBLIC_URL : 'phones need it for mic/GPS: npx cloudflared tunnel --url http://localhost:3000');
const twilio = ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_PHONE_NUMBER'].every(set);
out(twilio ? '✔' : '⚠', 'Phone line (Twilio)', twilio ? `${env.TWILIO_PHONE_NUMBER}, speech: ${env.TELEPHONY_STT || 'twilio'}` : 'not set: caller app and simulator still work');
out(set('DATABASE_URL') ? '✔' : '⚠', 'Database', set('DATABASE_URL') ? 'Postgres' : 'memory: state resets when the server restarts');
out(env.AUTH_ENABLED === 'true' ? '✔' : '⚠', 'Login', env.AUTH_ENABLED === 'true' ? `on${set('AUTH_SECRET') ? '' : ' (set AUTH_SECRET so tokens survive restarts)'}` : 'off: anyone on the network can open the console');

const tileDir = path.resolve(env.TILE_CACHE_DIR || path.join(ROOT, 'data/tiles'));
let tiles = 0;
const walk = (d) => { for (const e of fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }) : []) e.isDirectory() ? walk(path.join(d, e.name)) : (tiles += e.name.endsWith('.png')); };
walk(tileDir);
out(tiles > 200 ? '✔' : '⚠', 'Offline map tiles', tiles > 200 ? `${tiles} cached` : `${tiles} cached: do one online rehearsal of every screen to fill the cache`);

const port = Number(env.PORT) || 3000;
try {
  const sys = await fetch(`http://127.0.0.1:${port}/api/system`, { signal: AbortSignal.timeout(2000) }).then((r) => r.json());
  out('✔', 'Server running', `http://localhost:${port} · store=${sys.store?.mode} · realtime=${sys.realtime?.enabled === false ? 'off' : 'on'}`);
} catch {
  out('✖', 'Server running', `nothing on port ${port}: npm start`);
}

if (live) {
  console.log('\n  Live checks');
  if (set('WHISPER_API_KEY')) {
    try {
      const r = await fetch(String(env.WHISPER_API_URL || 'https://api.openai.com/v1/audio/transcriptions').replace(/audio\/transcriptions$/, 'models'), { headers: { Authorization: `Bearer ${env.WHISPER_API_KEY}` }, signal: AbortSignal.timeout(8000) });
      out(r.ok ? '✔' : '✖', 'Whisper key', r.ok ? 'accepted' : `HTTP ${r.status}`);
    } catch (e) { out('✖', 'Whisper key', e.message); }
  }
  if (set('BHASHINI_API_KEY')) {
    try {
      const { bhashiniTts } = await import('../server/bhashini.js');
      const a = await bhashiniTts('namaste', 'hi-IN', env);
      out(a?.length ? '✔' : '✖', 'Bhashini', a?.length ? 'spoke a test phrase' : 'no audio');
    } catch (e) { out('✖', 'Bhashini', e.message); }
  }
  if (twilio) {
    try {
      const auth = Buffer.from(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`).toString('base64');
      const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}.json`, { headers: { Authorization: `Basic ${auth}` }, signal: AbortSignal.timeout(8000) });
      const a = await r.json().catch(() => ({}));
      out(r.ok ? '✔' : '✖', 'Twilio account', r.ok ? `${a.status}${a.type === 'Trial' ? ' (trial: verified numbers only)' : ''}` : `HTTP ${r.status}`);
    } catch (e) { out('✖', 'Twilio account', e.message); }
  }
  if (set('PUBLIC_URL')) {
    try {
      const r = await fetch(`${env.PUBLIC_URL.replace(/\/+$/, '')}/api/health`, { signal: AbortSignal.timeout(8000) });
      out(r.ok ? '✔' : '✖', 'Tunnel reaches server', r.ok ? env.PUBLIC_URL : `HTTP ${r.status}`);
    } catch (e) { out('✖', 'Tunnel reaches server', e.message); }
  }
}

console.log(`\n  ${fails ? `${fails} thing(s) to fix before the demo.` : 'Ready. Not connected to 112: handoffs go to the mock ERSS receiver (/erss).'}\n`);
process.exitCode = fails ? 1 : 0;
