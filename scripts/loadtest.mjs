/**
 * Small load test: N dispatchers at once (default 20), each with a live socket, each sending
 * real caller sentences through /api/parse and /api/resolve several times.
 *
 *   npm run loadtest                 starts its own server in this process (offline, GEOCODER=local)
 *   npm run loadtest -- --url=http://localhost:3000 --users=20 --rounds=10
 *
 * Fails (exit 1) on any error, or if the slowest 5% of requests take longer than --p95ms (default 2000).
 */
import { io } from 'socket.io-client';

const arg = (k, d) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const USERS = Number(arg('users', 20));
const ROUNDS = Number(arg('rounds', 10));
const P95_LIMIT = Number(arg('p95ms', 2000));
let base = arg('url', '');

const SENTENCES = [
  ['en-IN', 'Madam, I am near Wipro Gate. Accident on the opposite side, just before the toll plaza, towards Bengaluru.'],
  ['en-IN', 'Accident near Shamshabad bus stop on the flyover, Hyderabad side'],
  ['en-IN', 'second petrol pump after the school, towards Hyderabad'],
  ['hi-IN', 'Wipro gate ke paas hoon, toll plaza se pehle, Bengaluru ki taraf accident hua hai'],
  ['te-IN', 'Wipro gate daggara unnanu, toll plaza mundu, Bengaluru vaipu accident'],
  ['kn-IN', 'Wipro gate hattira idini, toll plaza munche accident aagide'],
  ['ta-IN', 'Wipro gate pakkathula irukken, toll plaza munnadi accident'],
  ['en-IN', 'there is a crash near Electronic City toll, Hosur side'],
  ['en-IN', 'I do not know where I am, there is a big tree and a temple'],
];

let server;
if (!base) {
  process.env.GEOCODER = 'local';
  process.env.GROQ_API_KEY = ''; // no outside calls from a load test
  process.env.THIKANA_IGNORE_CORRIDORS = '';
  const http = await import('node:http');
  const { createApp } = await import('../server/index.js');
  const { attachRealtime } = await import('../server/realtime.js');
  server = http.createServer(createApp());
  attachRealtime(server);
  await new Promise((r) => server.listen(0, r));
  base = `http://localhost:${server.address().port}`;
}

const times = [];
const errors = [];
async function timed(label, fn) {
  const t0 = performance.now();
  try {
    return await fn();
  } catch (e) {
    errors.push(`${label}: ${e.message}`);
  } finally {
    times.push(performance.now() - t0);
  }
}
const post = async (path, body) => {
  const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${path} HTTP ${r.status}`);
  return r.json();
};

async function user(n) {
  const sock = io(base, { transports: ['websocket'], reconnection: false, timeout: 5000 });
  await new Promise((ok) => {
    sock.once('connect', ok);
    sock.once('connect_error', (e) => { errors.push(`user ${n} socket: ${e.message}`); ok(); });
  });
  for (let i = 0; i < ROUNDS; i++) {
    const [lang, text] = SENTENCES[(n + i) % SENTENCES.length];
    const parsed = await timed(`user ${n} parse`, () => post('/api/parse', { text, lang }));
    if (parsed) {
      const r = await timed(`user ${n} resolve`, () => post('/api/resolve', { parsed }));
      if (r && !Array.isArray(r.candidates)) errors.push(`user ${n} resolve: no candidates list`);
    }
  }
  sock.close();
}

const t0 = performance.now();
const mem0 = process.memoryUsage().rss;
await Promise.all(Array.from({ length: USERS }, (_, n) => user(n)));
const wall = performance.now() - t0;

times.sort((a, b) => a - b);
const pct = (p) => Math.round(times[Math.min(times.length - 1, Math.floor((p / 100) * times.length))] || 0);
console.log(`Load test: ${USERS} users x ${ROUNDS} rounds against ${base}`);
console.log(`  requests     ${times.length} in ${(wall / 1000).toFixed(1)} s  (${Math.round(times.length / (wall / 1000))}/s)`);
console.log(`  latency ms   p50 ${pct(50)}   p95 ${pct(95)}   max ${pct(100)}`);
if (server) console.log(`  memory       +${Math.round((process.memoryUsage().rss - mem0) / 1e6)} MB`);
console.log(`  errors       ${errors.length}`);
for (const e of errors.slice(0, 10)) console.log(`    ${e}`);

server?.close();
const fail = errors.length > 0 || pct(95) > P95_LIMIT;
console.log(fail ? 'FAIL' : 'PASS');
process.exit(fail ? 1 : 0);
