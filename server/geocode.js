/**
 * Named-place lookup ("Silk Board junction", "LIMS hospital", "Majestic bus stand").
 *
 *   1. local gazetteer  named landmarks in every loaded corridor (offline, instant)
 *   2. Photon           self-hosted OSM geocoder, PHOTON_URL (offline-capable)
 *   3. Nominatim        public OSM geocoder, India only, max 1 request/s (usage policy)
 *
 *   GEOCODER=auto (default) | local (offline only, nothing leaves the machine) | off
 *
 * Privacy: in "auto" mode the extracted place words (not the whole transcript, not the
 * caller's number) are sent to Nominatim/Photon. Use GEOCODER=local to keep all text local.
 * Every result is a landmark reference with an uncertainty radius, never an exact incident spot,
 * and still needs dispatcher confirmation.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { allCorridors, nearestCorridor } from './corridors.js';
import { distanceMeters } from './resolver.js';
import { directionPatternsForLabel } from '../client/src/voice/places.js';

// Words that are never part of a place name.
const STOP = new Set(`i im i'm am at near nearby the a an of to in on my me we us are is was be here there this that
security guard watchman staff worker working work job driver ni nenu naanu naan
please help emergency accident urgent hurry fast quick come send need ambulance police sir madam bhai anna akka
ke ki ka ko paas pass mein main hoon hun hu hai hain se aage peeche pichhe saamne samne baad pehle wala wali wale
alli iddini iddeeni idini hattira aagide aaythu aagi kade kitta pakkathula pakkam irukken irukkaen iruken nadandhuchu nadanthathu ange inge
daggara pakkana ventane lo undi unnanu unnamu akkada ikkada tarvata mundu venaka edurugaa
kindha kinda kinde kindhi meeda meedha mida paina pai lopala bayata upar oopar neeche niche andar bahar kelage kelagade mele melge olage horage keezh keezhe keezha mela mele ulle veliye
side opposite after before behind between beside next front back left right towards toward from road-side
umm um uh hmm hello hi haan han nahi na yes no ok okay avunu kaadu ji ha jaldi please call caller
first second third fourth fifth 1st 2nd 3rd 4th 5th pehla pehli pehle doosra doosri doosre dusra dusre teesra teesri teesre
modati rendava rendo moodava mudava naalugava one two three
bleeding injured hurt fell crash collision fire unconscious breathing saans khoon
kuch kuchh samajh samaj samajhta samajhti aa aaya aayi aao raha rahi rahe tha thi the hoga pata maloom malum kahan kaha kidhar
mujhe mera meri mere hum ham aap aapka tum yahan wahan abhi bas bachao madad karo kar kya kyun kaun koi bahut
naaku teliyadu telidu emi ekkada ikkade cheppandi randi tondaraga
bike scooter scooty car auto lorry truck vehicle tempo cab taxi
where what dont don't know idk lost somewhere think maybe just now quickly someone anyone
there's theres it's its been can could see saw seen exact location place address but and or so it im happened has have had
hattira hatra idini idheeni iddini iddene ide aagide aaythu agide munche munde nantara swalpa kade kadeg
pakkathula pakkathil pakkam irukken irukkiren irukku munnadi munnaadi pinnadi thaandi taandi konjam vibathu
undhi unnanu ayyindi jarigindi thoda zara hua hui hai hoon pehle baad aage peeche ki ke ka taraf`.split(/\s+/));

// Generic landmark words: fine inside a place name, but not a place on their own.
const GENERIC = new Set(`petrol pump bunk bank school college temple mandir gudi kovil church masjid mosque hospital clinic
bus stop stand station junction circle chowk crossroad crossroads cross signal flyover bridge toll plaza gate mall
metro railway market road highway nh colony nagar village tank tree shop hotel dhaba restaurant office`.split(/\s+/));

const MAX_TOKENS = 6;
const cache = new Map(); // query|focus -> { at, results }
const CACHE_MS = 24 * 60 * 60 * 1000;
const places = new Map(); // id -> place (so a geocoded place can be confirmed and dispatched)
let lastNominatim = 0;

export function geocoderMode(env = process.env) {
  const m = String(env.GEOCODER || 'auto').toLowerCase();
  return ['auto', 'local', 'off'].includes(m) ? m : 'auto';
}

/**
 * Pulls the place-name part out of what the caller said, or null if there is none.
 * Direction labels of loaded corridors ("Hyderabad side") are removed first.
 */
export function extractPlaceQuery(text) {
  const { incident, caller } = extractPlaceQueries(text);
  return incident || caller;
}

// "I'm a security guard at M5 Mall", "calling from the mall": where the CALLER is.
const CALLER_CUE = /\b(i'?m|i am|we are|we'?re|i work|working|guard|watchman|staff|calling|call(ing)? you|main|mai|nenu|naanu|naan)\b[^.]*?\b(at|from|in|near|inside|outside|mein|daggara|lo|hattira|alli)\s*$/i;
const POSTPOSITION = /^\s*(lo|loni|daggara|dagara|mein|me|ke paas|paas|hattira|alli|kitta|pakkathula|pakkana|pakka)(?=$|[^\p{L}])/iu;
const FIRST_PERSON = /(^|[^\p{L}])(nenu|memu|main|mai|hum|naanu|naavu|naan|naanga|i am|i'm|im|we are)(?=$|[^\p{L}])/iu;
// "… daggara unna", "… ke paas hoon", "… hattira iddini": a verb of being right after the place.
const BEING = /^\s*(unna|unnanu|unnaanu|unnam|unnanu|hoon|hun|hu|hain|iddini|iddeeni|iddene|irukken|irukkiren|irukkom)(?=$|[^\p{L}])/iu;
// "accident near the toll gate", "crash at …": where the INCIDENT is.
const INCIDENT_WORD = /\b(accident|crash|crashed|collision|collided|incident|fire|hit|fell|overturned|toppled|skidded|injured|bleeding|happened|ho gaya|hua|ayyindi|jarigindi|aagide|nadandhuchu)\b/i;

/**
 * The place the incident is at, and the place the caller is at, when they said both:
 * "I'm a guard at M5 ECity Mall … accident near the Electronic City Toll Gate"
 *   → { incident: "Electronic City Toll Gate", caller: "M5 ECity Mall" }.
 * Either may be null. With one place and no cue, it is the incident place.
 */
export function extractPlaceQueries(text) {
  let t = String(text || '');
  for (const c of allCorridors()) {
    for (const label of [c.road?.endA, c.road?.endB]) {
      if (!label) continue;
      // The label and every way of saying it: "Bengaluru ki taraf", "towards Bengaluru".
      for (const phrase of [label, ...directionPatternsForLabel(label)].sort((a, b) => b.length - a.length)) {
        t = t.replace(new RegExp(`(^|[^\\p{L}])${phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[^\\p{L}])`, 'igu'), '$1 ');
      }
    }
  }
  // A place name is a contiguous run of words: never join words across sentences or
  // across stop words ("Wipro Gate. There's been…" must not become "Wipro Gate There's").
  const runs = [];
  // Sentences split on . ! ? ; and newlines; a comma ends a run but keeps the sentence context.
  for (const sentence of t.replace(/[‘’]/g, "'").split(/[.!?;\n]+/)) {
    const incidentAt = sentence.search(INCIDENT_WORD); // -1 when this sentence has no incident word
    let run = [];
    let runStart = 0;
    let afterDirection = false; // "towards Gurugram": a direction, not the place
    const push = (end) => {
      if (!run.length || afterDirection) return;
      const before = sentence.slice(0, runStart);
      const caller = CALLER_CUE.test(before) && !(incidentAt >= 0 && incidentAt < runStart && incidentAt >= before.search(CALLER_CUE));
      run.role = caller ? 'caller' : incidentAt >= 0 && incidentAt < end ? 'incident' : incidentAt >= 0 ? 'incident' : 'unknown';
      // Indian languages put the place BEFORE the postposition: "nenu M5 mall lo security guard ni",
      // "main mall mein hoon", "naanu mall alli iddini". With "I" in the sentence and no incident
      // word right after it, that place is the caller's.
      const after = sentence.slice(end);
      const post = after.match(POSTPOSITION);
      const beingNext = post && BEING.test(after.slice(post[0].length));
      if (post && FIRST_PERSON.test(sentence) && (beingNext || !INCIDENT_WORD.test(after.slice(0, post[0].length + 30)))) {
        run.role = 'caller';
        run.byPostposition = true;
      }
      runs.push(run);
    };
    const re = /[^\s,]+|,/g;
    let m;
    while ((m = re.exec(sentence))) {
      const w = m[0].replace(/[^\p{L}\p{N}'-]+/gu, '');
      const lw = w.toLowerCase();
      if (!w || m[0] === ',' || STOP.has(lw) || !/[a-z]/i.test(w)) {
        push(m.index);
        run = [];
        if (w) afterDirection = ['towards', 'toward'].includes(lw);
        else if (m[0] === ',') afterDirection = false;
      } else {
        if (!run.length) runStart = m.index;
        run.push(w);
      }
      if (/,$/.test(m[0]) && run.length) {
        push(m.index);
        run = [];
        afterDirection = false;
      }
    }
    push(sentence.length);
  }
  // "VHS hospital", "RR Hospital": short capitalised names count when a landmark word follows.
  const isSpecific = (w, run = []) => !GENERIC.has(w.toLowerCase()) && !/^\d+$/.test(w)
    && (w.length >= 3 || /^[a-z]+\d+$/i.test(w) || (/^[A-Z]{2}$/.test(w) && run.some((x) => GENERIC.has(x.toLowerCase()))));
  const named = runs.filter((r) => r.some((w) => isSpecific(w, r)));
  // Prefer a run that reads like a place ("Wipro Gate", "LIMS hospital") over a lone word.
  const pick = (list) => {
    if (!list.length) return null;
    const best = list.find((r) => r.some((w) => GENERIC.has(w.toLowerCase()))) || list[0];
    return best.slice(0, MAX_TOKENS).join(' ');
  };
  // "nenu M5 mall lo security guard ni": the place before "lo" is the caller's; the words after it
  // ("security guard") are who they are, not a place.
  if (named.some((r) => r.byPostposition)) for (const r of named) if (r.role === 'caller' && !r.byPostposition) r.role = 'unknown';
  const callerRuns = named.filter((r) => r.role === 'caller');
  const incidentRuns = named.filter((r) => r.role === 'incident');
  const otherRuns = named.filter((r) => r.role === 'unknown');
  const caller = pick(callerRuns);
  // Only split caller / incident when the caller said where THEY are; otherwise every place is the incident's.
  const incident = callerRuns.length ? pick(incidentRuns) || pick(otherRuns) : pick([...incidentRuns, ...otherRuns]) || pick(named);
  return { incident: incident && incident !== caller ? incident : callerRuns.length ? null : incident, caller: callerRuns.length ? caller : null };
}

function placeId(source, lat, lon, name) {
  return `place:${crypto.createHash('sha1').update(`${source}|${lat.toFixed(5)}|${lon.toFixed(5)}|${name}`).digest('hex').slice(0, 12)}`;
}

function remember(p) {
  places.set(p.id, p);
  if (places.size > 2000) places.delete(places.keys().next().value);
  return p;
}

/** A geocoded place previously returned to a client (for confirmation / dispatch). */
export function getPlace(id) {
  return places.get(String(id)) || null;
}

const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, ' ').split(/\s+/).filter(Boolean);

// --- City gazetteer: every named place in a city (data/gazetteer/<city>.json, from
// `npm run fetch-gazetteer`). Searched offline after the corridor landmarks.
// THIKANA_GAZETTEER=off disables it; a path points at another folder.
let gazetteer = null; // { entries, index: word -> entry indexes }
function loadGazetteer() {
  if (gazetteer) return gazetteer;
  gazetteer = { entries: [], index: new Map() };
  const setting = process.env.THIKANA_GAZETTEER;
  if (String(setting).toLowerCase() === 'off') return gazetteer;
  const dir = setting ? path.resolve(setting) : path.resolve(new URL('../data/gazetteer', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { return gazetteer; }
  for (const f of files) {
    try {
      for (const p of JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))) {
        if (!p?.name || !Number.isFinite(p.lat)) continue;
        // OSM names that are really sentences ("Once upon a time there were …", "Amazing little
        // bakery! No idea why …") are not names a caller would say.
        if (p.name.length > 48 || /[!?]/.test(p.name) || p.name.trim().split(/\s+/).length > 6) continue;
        const i = gazetteer.entries.push({ ...p, city: f.replace(/\.json$/, '') }) - 1;
        for (const w of new Set([...norm(p.name), ...norm(p.alt)])) {
          if (!gazetteer.index.has(w)) gazetteer.index.set(w, []);
          gazetteer.index.get(w).push(i);
        }
      }
    } catch (e) {
      console.error(`[thikana-geocode] gazetteer ${f}: ${e.message}`);
    }
  }
  return gazetteer;
}
export function gazetteerSize() {
  return loadGazetteer().entries.length;
}

// What kind of place the caller asked for: "toll gate" wants a toll booth, not "Electronic City Phase 2".
const TYPE_HINTS = [
  [/\btoll\b/, /toll/],
  [/\bmall\b/, /mall|retail|commercial/],
  [/\b(hospital|clinic)\b/, /hospital|clinic|doctors|healthcare/],
  [/\b(school|college|university)\b/, /school|college|university|kindergarten/],
  [/\b(temple|mandir|gudi|kovil|church|masjid|mosque)\b/, /place_of_worship|temple|church|mosque/],
  [/\b(petrol|bunk|pump)\b/, /fuel/],
  [/\bbus (stop|stand|station)\b/, /bus_stop|bus_station|platform|stop_position/],
  [/\b(metro|railway|train)\b/, /station|subway|train|halt/],
  [/\b(signal|junction|circle)\b/, /traffic_signals|junction/],
  [/\b(hotel|restaurant|dhaba)\b/, /hotel|restaurant|fast_food|cafe/],
];
function typeFit(query, type, name = '') {
  const q = String(query).toLowerCase();
  const wanted = TYPE_HINTS.filter(([re]) => re.test(q));
  if (!wanted.length) return 1;
  const n = String(name).toLowerCase();
  // Fits when the place's type OR its own name says it ("VHS hospital" stored as a plain landmark).
  return wanted.some(([re, t]) => t.test(String(type || '')) || re.test(n)) ? 1 : 0.93;
}

function matchScore(query, q, acronyms, name) {
  const words = norm(name);
  const hits = q.filter((w) => words.some((x) => x === w || (w.length >= 4 && x.length >= 4 && (x.startsWith(w) || w.startsWith(x)))));
  // At least one real word must match: "aa" or "raha" alone is never a place. A short
  // capitalised name the caller said ("VHS", "RR") counts when it matches exactly.
  if (!hits.some((w) => w.length >= 4 || (acronyms.has(w) && words.includes(w)))) return 0;
  const base = hits.length / q.length;
  if (base < 0.5) return 0;
  // Prefer the full name the caller said: "Chaitanya Hospital" over "Sri Chaitanya School".
  const full = norm(query);
  const fullFrac = full.filter((w) => words.includes(w)).length / full.length;
  // …and the exact name over a longer one: "Veterinary College" over "Bombay Veterinary College".
  const lengthFit = Math.min(1, full.length / words.length);
  return base * (0.9 + 0.1 * fullFrac) * (0.97 + 0.03 * lengthFit);
}

/** Token-overlap match against named landmarks in all corridors, then the city gazetteer. */
export function searchLocal(query) {
  const q = norm(query).filter((w) => !GENERIC.has(w));
  if (!q.length) return [];
  const acronyms = new Set(String(query).split(/\s+/).filter((w) => /^[A-Z0-9]{2,4}$/.test(w) && /[A-Z]/.test(w)).map((w) => w.toLowerCase()));
  const out = [];
  for (const c of allCorridors()) {
    for (const lm of [...(c.landmarks || []), ...(c.customLandmarks || [])]) {
      if (!lm.name || /^unnamed/i.test(lm.name)) continue;
      const score = matchScore(query, q, acronyms, lm.name) * typeFit(query, lm.type, lm.name);
      if (!score) continue;
      out.push(remember({
        id: placeId('local', lm.lat, lm.lon, lm.name), name: lm.name, displayName: `${lm.name} · ${c.name}`,
        lat: lm.lat, lon: lm.lon, type: lm.type || 'landmark', source: 'local', corridorId: c.id,
        landmarkId: lm.id, relevanceClass: lm.relevanceClass, radiusMeters: 100, score: Math.round(score * 100) / 100,
      }));
    }
  }
  // City gazetteer: only entries sharing a word with the query (word index, so 50k places stay fast).
  const g = loadGazetteer();
  if (g.entries.length) {
    const ids = new Set();
    for (const w of q) {
      for (const [word, list] of g.index) {
        if (word === w || (w.length >= 4 && word.length >= 4 && (word.startsWith(w) || w.startsWith(word)))) list.forEach((i) => ids.add(i));
      }
    }
    const gz = [];
    for (const i of ids) {
      const p = g.entries[i];
      const score = Math.max(matchScore(query, q, acronyms, p.name), p.alt ? matchScore(query, q, acronyms, p.alt) : 0) * typeFit(query, p.type, p.name) * 0.99;
      if (score) gz.push({ p, score });
    }
    for (const { p, score } of gz.sort((a, b) => b.score - a.score).slice(0, 12)) {
      const near = nearestCorridor(p);
      const onRoad = near && near.distance < 500 ? near.corridor : null;
      out.push(remember({
        id: placeId('gazetteer', p.lat, p.lon, p.name), name: p.name,
        displayName: `${p.name} · ${onRoad ? onRoad.name : p.city[0].toUpperCase() + p.city.slice(1)}`,
        lat: p.lat, lon: p.lon, type: p.type || 'landmark', source: 'gazetteer', corridorId: onRoad?.id ?? null,
        radiusMeters: 150, score: Math.round(score * 100) / 100,
      }));
    }
  }
  // One place can sit on two corridors (Silk Board starts Hosur Road and the ORR): keep it once.
  return out
    .sort((a, b) => b.score - a.score)
    .filter((r, i, arr) => !arr.slice(0, i).some((o) => o.name.toLowerCase() === r.name.toLowerCase() && distanceMeters(o, r) < 300))
    .slice(0, 8);
}

function radiusFor(kind = '') {
  const k = String(kind).toLowerCase();
  if (/(house|building|amenity|shop|fuel|hospital|school|place_of_worship|bus_stop|station)/.test(k)) return 150;
  if (/(road|street|highway|junction|square|neighbourhood|quarter)/.test(k)) return 400;
  if (/(suburb|village|hamlet)/.test(k)) return 1500;
  if (/(city|town|county|state_district)/.test(k)) return 5000;
  return 300;
}

async function photon(query, focus, env) {
  const u = new URL('/api', env.PHOTON_URL);
  u.searchParams.set('q', query);
  u.searchParams.set('limit', '5');
  if (focus) { u.searchParams.set('lat', focus.lat); u.searchParams.set('lon', focus.lon); }
  const res = await fetch(u, { signal: AbortSignal.timeout(4000) });
  if (!res.ok) throw new Error(`Photon HTTP ${res.status}`);
  const data = await res.json();
  return (data.features || [])
    .filter((f) => !f.properties?.countrycode || f.properties.countrycode === 'IN')
    .map((f) => {
      const [lon, lat] = f.geometry.coordinates;
      const p = f.properties || {};
      const name = p.name || p.street || query;
      return { name, displayName: [p.name, p.street, p.district || p.city, p.state].filter(Boolean).join(', '), lat, lon, kind: `${p.osm_key}:${p.osm_value}` };
    });
}

async function nominatim(query, focus, env) {
  // Usage policy: at most one request per second, identify the application.
  const wait = 1100 - (Date.now() - lastNominatim);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastNominatim = Date.now();
  const u = new URL(env.NOMINATIM_URL || 'https://nominatim.openstreetmap.org/search');
  u.searchParams.set('q', query);
  u.searchParams.set('format', 'jsonv2');
  u.searchParams.set('countrycodes', 'in');
  u.searchParams.set('limit', '5');
  if (focus) {
    const d = 0.5; // prefer results near the caller, but do not exclude others
    u.searchParams.set('viewbox', `${focus.lon - d},${focus.lat + d},${focus.lon + d},${focus.lat - d}`);
  }
  const res = await fetch(u, {
    headers: { 'User-Agent': 'Thikana-prototype/0.3 (emergency location demo)', 'Accept-Language': 'en' },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`Nominatim HTTP ${res.status}`);
  const data = await res.json();
  return data.map((r) => ({
    name: r.name || String(r.display_name || query).split(',')[0],
    displayName: r.display_name, lat: Number(r.lat), lon: Number(r.lon), kind: `${r.category}:${r.type}`,
  }));
}

/**
 * Finds named places for a query. Never throws: provider failures just return fewer results.
 * @param {string} query
 * @param {{ focus?: {lat,lon} }} opts  caller GPS, if shared, to rank nearby results first
 * @returns {Promise<Array>} places with id, lat, lon, radiusMeters, source
 */
/**
 * Words that name a KIND of place, not a place: "bakery", "big tree", "petrol bunk".
 * A query made only of these matches hundreds of places across a city, so without the
 * caller's phone location it must not become a pin: the corridor parser or a question handles it.
 */
const GENERIC_WORDS = new Set(`a an the this that some one big small little old new large huge tall main
  near opposite beside behind front side corner road street lane cross circle junction signal stop bus
  tree trees shop shops store bakery hotel restaurant dhaba cafe tea stall kirana medical pharmacy
  hospital clinic school college temple church mosque masjid mandir gudi petrol bunk pump station
  gate building mall bridge flyover toll plaza park ground office bank atm market house apartment
  hall tower complex company factory showroom garage hostel pg theatre cinema
  chettu dukanam dukaan kottu badi peda chinna pedda`.split(/\s+/).filter(Boolean));
export function isGenericQuery(query) {
  const words = String(query || '').toLowerCase().normalize('NFKD').replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean);
  return words.length > 0 && words.every((w) => GENERIC_WORDS.has(w));
}

export async function geocode(query, { focus = null, env = process.env } = {}) {
  const mode = geocoderMode(env);
  if (!query || mode === 'off') return [];
  if (!focus && isGenericQuery(query)) return [];
  let local = searchLocal(query);
  // Several branches of one name ("Kalamandir"): the one nearest the caller first.
  if (focus && local.length > 1) {
    const top = local[0].score ?? 0;
    const near = (p) => distanceMeters(focus, p);
    const tied = local.filter((p) => (p.score ?? 0) >= top - 0.05).sort((x, y) => near(x) - near(y));
    local = [...tied, ...local.filter((p) => !tied.includes(p))];
  }
  if (mode === 'local' || local.some((p) => p.score >= 0.95)) return local;

  const key = `${query.toLowerCase()}|${focus ? `${focus.lat.toFixed(2)},${focus.lon.toFixed(2)}` : ''}`;
  const hit = cache.get(key);
  // Weak offline guesses ("Mysore Road" for "Mysore Palace") must not push the online answer out.
  const merge = (remote) => [...local, ...remote].sort((a, b) => (b.score ?? 0) - (a.score ?? 0)).slice(0, 5);
  if (hit && Date.now() - hit.at < CACHE_MS) return merge(hit.results);

  let remote = [];
  const providers = [env.PHOTON_URL && ((q) => photon(q, focus, env)), (q) => nominatim(q, focus, env)].filter(Boolean);
  // Second try with only the distinctive words: "Majestic bus stand" → "Majestic".
  const core = norm(query).filter((w) => !GENERIC.has(w)).join(' ');
  const queries = core && core !== query.toLowerCase() ? [query, core] : [query];
  outer: for (const q of queries) {
    for (const p of providers) {
      try {
        remote = await p(q);
        if (remote.length) break outer;
      } catch (e) {
        console.error(`[thikana-geocode] ${e.message}`);
      }
    }
  }
  const results = remote
    .filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lon))
    // Same name within 100 m is the same place (OSM often has a node and a way for it).
    .filter((r, i, arr) => !arr.slice(0, i).some((o) => o.name === r.name && distanceMeters(o, r) < 100))
    .map((r) => {
      const d = focus ? distanceMeters(focus, r) : null;
      return remember({
        id: placeId('osm', r.lat, r.lon, r.name), name: r.name, displayName: r.displayName, lat: r.lat, lon: r.lon,
        type: 'named_place', source: env.PHOTON_URL ? 'photon' : 'nominatim', radiusMeters: radiusFor(r.kind),
        kind: r.kind, distanceFromCallerMeters: d == null ? null : Math.round(d), score: 0.6,
      });
    })
    .sort((a, b) => (a.distanceFromCallerMeters ?? 0) - (b.distanceFromCallerMeters ?? 0));
  cache.set(key, { at: Date.now(), results });
  return merge(results);
}

export function resetGeocoder() {
  cache.clear();
  places.clear();
  lastNominatim = 0;
}
