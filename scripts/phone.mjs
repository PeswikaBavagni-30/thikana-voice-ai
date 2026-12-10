#!/usr/bin/env node
/**
 * Twilio phone line helper (reads .env).
 *
 *   npm run phone -- status              what is configured
 *   npm run phone -- setup               point the Twilio number's webhooks at PUBLIC_URL
 *   npm run phone -- ring 9876543210     Thikana calls this phone (trial: verified numbers only)
 *
 * Needs TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_PHONE_NUMBER and PUBLIC_URL (https tunnel).
 * The server must be running for calls to work.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { configureNumber, phoneStatus, ringPhone } from '../server/phoneLine.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envFile = path.join(ROOT, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const [cmd = 'status', arg] = process.argv.slice(2);
try {
  if (cmd === 'setup') {
    const r = await configureNumber();
    console.log(`\n  ${r.number} now sends calls to ${r.voiceUrl}\n  status callback: ${r.statusCallback}\n`);
  } else if (cmd === 'ring') {
    const r = await ringPhone(arg);
    console.log(`\n  Calling ${r.to} (Twilio ${r.sid}, ${r.status}). Answer, press a key for the trial message, then talk.\n`);
  } else {
    const s = phoneStatus();
    console.log(`\n  Twilio configured  ${s.configured ? 'yes' : 'no (TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN / TWILIO_PHONE_NUMBER)'}`);
    console.log(`  Number             ${s.number || '-'}`);
    console.log(`  PUBLIC_URL         ${s.publicUrl || 'not set (start a tunnel: npx cloudflared tunnel --url http://localhost:3000)'}`);
    console.log(`  Speech on calls    ${s.stt}`);
    console.log(`  Signature check    ${s.signatureCheck ? 'on' : 'off'}\n  ${s.trialNote}\n`);
  }
} catch (e) {
  console.error(`\n  ${e.message}\n`);
  process.exitCode = 1;
}
