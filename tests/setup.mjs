// Test defaults: never call the public geocoder from unit tests (offline, deterministic).
process.env.GEOCODER ??= 'local';
process.env.OVERPASS_BACKOFF_MS ??= '0';
// The city gazetteer (data/gazetteer) is tested in its own file; unit tests use corridor landmarks only.
process.env.THIKANA_GAZETTEER ??= 'off';
// Seeded city corridors (npm run seed-cities) live in data/corridors; unit tests use only the default road.
process.env.THIKANA_IGNORE_CORRIDORS ??= new URL('../data/corridors', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
process.env.ROUTER ??= 'local';
