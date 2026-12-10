/**
 * Downloads every named place a caller might mention in a city (malls, toll gates, offices,
 * hospitals, schools, temples, bus stops, …) from OpenStreetMap, for offline lookup.
 *
 *   npm run fetch-gazetteer                         Bengaluru (default)
 *   npm run fetch-gazetteer -- hyderabad 17.20,78.25,17.60,78.65
 *
 * Writes data/gazetteer/<city>.json: [{ name, lat, lon, type }]. Only the city box is sent to
 * Overpass: no caller words ever leave the machine for this.
 */
import fs from 'node:fs';
import path from 'node:path';

const CITIES = {
  bengaluru: '12.78,77.40,13.20,77.85',
};
const city = (process.argv[2] || 'bengaluru').toLowerCase();
const bbox = process.argv[3] || CITIES[city];
if (!bbox) {
  console.error(`No box for "${city}". Give one: npm run fetch-gazetteer -- ${city} south,west,north,east`);
  process.exit(1);
}

const KEYS = ['amenity', 'shop', 'tourism', 'leisure', 'office', 'barrier', 'public_transport', 'railway', 'aeroway', 'healthcare', 'historic', 'man_made'];
const HIGHWAY = 'bus_stop|toll_gantry|traffic_signals|motorway_junction';
const query = (box) => `[out:json][timeout:120];
(
${KEYS.map((k) => `  nwr["name"]["${k}"](${box});`).join('\n')}
  nwr["name"]["highway"~"^(${HIGHWAY})$"](${box});
  nwr["name"]["building"~"^(commercial|office|hospital|school|university|college|temple|church|mosque|retail|industrial|hotel|train_station)$"](${box});
  nwr["name"]["landuse"~"^(commercial|industrial|retail)$"](${box});
  nwr["name"]["place"~"^(suburb|neighbourhood|quarter|village|hamlet)$"](${box});
);
out center tags;`;

const URLS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function fetchBox(box) {
  for (let attempt = 0; attempt < 3; attempt++) {
    for (const url of URLS) {
      try {
        const r = await fetch(url, { method: 'POST', body: new URLSearchParams({ data: query(box) }), headers: { 'user-agent': 'thikana-gazetteer/1.0' } });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const j = await r.json();
        if (j.remark && /timed out|runtime error/i.test(j.remark)) throw new Error(j.remark);
        return j.elements || [];
      } catch (e) {
        console.error(`    ${new URL(url).host}: ${e.message.slice(0, 80)}`);
      }
    }
    await wait(5000 * (attempt + 1));
  }
  throw new Error(`could not download box ${box}`);
}

// The whole city is too big for one Overpass request: ask in a grid of tiles.
const [S, W, N, E] = bbox.split(',').map(Number);
const STEPS = Number(process.env.GAZ_STEPS || 4);
const elements = [];
for (let i = 0; i < STEPS; i++) {
  for (let j = 0; j < STEPS; j++) {
    const box = [S + ((N - S) * i) / STEPS, W + ((E - W) * j) / STEPS, S + ((N - S) * (i + 1)) / STEPS, W + ((E - W) * (j + 1)) / STEPS].map((x) => x.toFixed(4)).join(',');
    process.stdout.write(`  tile ${i * STEPS + j + 1}/${STEPS * STEPS} (${box}) … `);
    const els = await fetchBox(box);
    console.log(els.length);
    elements.push(...els);
    await wait(1500);
  }
}
const data = { elements };

const typeOf = (t) => t.barrier === 'toll_booth' || t.highway === 'toll_gantry' ? 'toll'
  : t.shop === 'mall' ? 'mall'
  : t.amenity || t.shop || t.tourism || t.leisure || t.office || t.highway || t.railway || t.public_transport || t.place || t.building || t.landuse || 'place';
const seen = new Set();
const out = [];
for (const e of data.elements || []) {
  const lat = e.lat ?? e.center?.lat;
  const lon = e.lon ?? e.center?.lon;
  const name = e.tags?.name;
  if (!name || !Number.isFinite(lat)) continue;
  const key = `${name.toLowerCase()}|${lat.toFixed(3)}|${lon.toFixed(3)}`;
  if (seen.has(key)) continue;
  seen.add(key);
  const p = { name, lat: +lat.toFixed(6), lon: +lon.toFixed(6), type: typeOf(e.tags) };
  if (e.tags['name:en'] && e.tags['name:en'] !== name) p.alt = e.tags['name:en'];
  out.push(p);
}
const dir = path.resolve('data/gazetteer');
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, `${city}.json`), JSON.stringify(out));
console.log(`Saved ${out.length} named places to data/gazetteer/${city}.json`);
