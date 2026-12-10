/**
 * Map tile cache (Phase 8): the browser asks /tiles/{z}/{x}/{y}.png; the server returns the
 * saved copy or fetches it once from TILE_URL and saves it under TILE_CACHE_DIR.
 *
 * Why: venue Wi-Fi fails. Open the demo views once while online (a rehearsal) and every tile
 * the demo needs is on disk; the maps then work with no internet.
 *
 * OpenStreetMap's tile policy forbids bulk pre-downloading, so this only caches tiles people
 * actually viewed, sends an identifying User-Agent, and keeps them (OSM asks clients to cache).
 * For heavy use point TILE_URL at your own or a commercial tile server.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const inflight = new Map();
const stats = { hits: 0, fetched: 0, misses: 0 };

export function tileCacheDir(env = process.env) {
  return path.resolve(env.TILE_CACHE_DIR || path.join(ROOT, 'data/tiles'));
}

function upstream(env, z, x, y) {
  return String(env.TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png')
    .replace('{z}', z).replace('{x}', x).replace('{y}', y);
}

async function fetchTile(env, z, x, y, file) {
  try {
    return await fetchTileOnce(env, z, x, y, file);
  } catch (e) {
    // One retry: a single dropped request should not leave a grey square.
    if (/HTTP 4\d\d/.test(e.message)) throw e;
    return fetchTileOnce(env, z, x, y, file);
  }
}

async function fetchTileOnce(env, z, x, y, file) {
  const res = await fetch(upstream(env, z, x, y), {
    headers: { 'User-Agent': 'Thikana-prototype/0.3 (emergency-dispatch hackathon demo; tile cache)' },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`tile HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf);
  return buf;
}

export function createTileHandler(env = process.env) {
  return async (req, res) => {
    const [z, x, y] = [req.params.z, req.params.x, req.params.y].map(Number);
    if (![z, x, y].every(Number.isInteger) || z < 0 || z > 19 || x < 0 || y < 0 || x >= 2 ** z || y >= 2 ** z) {
      return res.status(400).end();
    }
    const file = path.join(tileCacheDir(env), String(z), String(x), `${y}.png`);
    res.set('Cache-Control', 'public, max-age=604800');
    if (fs.existsSync(file)) {
      stats.hits += 1;
      return res.type('png').sendFile(file);
    }
    if (String(env.TILES_OFFLINE).toLowerCase() === 'true') {
      stats.misses += 1;
      return res.status(404).end();
    }
    const key = `${z}/${x}/${y}`;
    try {
      if (!inflight.has(key)) inflight.set(key, fetchTile(env, z, x, y, file).finally(() => inflight.delete(key)));
      const buf = await inflight.get(key);
      stats.fetched += 1;
      return res.type('png').send(buf);
    } catch {
      stats.misses += 1;
      res.set('Cache-Control', 'no-store');
      return res.status(404).end();
    }
  };
}

/** Number of tiles on disk (for /api/system and the preflight check). */
let counted = { at: 0, dir: null, count: 0 };
export function tileCacheStatus(env = process.env) {
  const dir = tileCacheDir(env);
  if (counted.dir === dir && Date.now() - counted.at < 30000) return { cached: counted.count, ...stats, offline: String(env.TILES_OFFLINE).toLowerCase() === 'true' };
  let count = 0;
  const walk = (d) => {
    for (const e of fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }) : []) {
      if (e.isDirectory()) walk(path.join(d, e.name));
      else if (e.name.endsWith('.png')) count += 1;
    }
  };
  walk(dir);
  counted = { at: Date.now(), dir, count };
  return { cached: count, ...stats, offline: String(env.TILES_OFFLINE).toLowerCase() === 'true' };
}
