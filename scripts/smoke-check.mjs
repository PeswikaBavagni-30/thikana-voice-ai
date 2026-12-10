/**
 * Simple smoke check against a running Thikana instance.
 * Usage: node scripts/smoke-check.mjs [baseUrl]
 */

const baseUrl = process.argv[2] || 'http://localhost:3000';

async function run() {
  const healthRes = await fetch(`${baseUrl}/api/health`);
  if (!healthRes.ok) {
    throw new Error(`Health endpoint failed with HTTP ${healthRes.status}`);
  }

  const health = await healthRes.json();
  if (
    health.status !== 'ok' ||
    health.parser !== 'offline' ||
    (health.data !== 'osm' && health.data !== 'sample')
  ) {
    throw new Error(`Unexpected health payload: ${JSON.stringify(health)}`);
  }

  const dataRes = await fetch(`${baseUrl}/api/data`);
  if (!dataRes.ok) {
    throw new Error(`Data endpoint failed with HTTP ${dataRes.status}`);
  }

  const dataset = await dataRes.json();
  if (!Array.isArray(dataset.landmarks) || !Array.isArray(dataset.road?.points)) {
    throw new Error('Unexpected /api/data structure');
  }

  const parseRes = await fetch(`${baseUrl}/api/parse`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text: 'highway pe doosre petrol pump ke baad school ke paas',
      lang: 'hi-IN',
    }),
  });
  if (!parseRes.ok) {
    throw new Error(`Parse endpoint failed with HTTP ${parseRes.status}`);
  }
  const parsed = await parseRes.json();

  const resolveRes = await fetch(`${baseUrl}/api/resolve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ parsed }),
  });
  if (!resolveRes.ok) {
    throw new Error(`Resolve endpoint failed with HTTP ${resolveRes.status}`);
  }
  const resolved = await resolveRes.json();

  const pageRes = await fetch(baseUrl);
  if (!pageRes.ok) {
    throw new Error(`Main page failed with HTTP ${pageRes.status}`);
  }

  const html = await pageRes.text();
  if (!html.includes('Thikana')) {
    throw new Error('Main HTML page does not contain "Thikana"');
  }

  console.log('Smoke check passed:', {
    baseUrl,
    health,
    landmarkCount: dataset.landmarks.length,
    roadPoints: dataset.road.points.length,
    topCandidate: resolved.candidates?.[0]?.name || null,
  });
}

run().catch((err) => {
  console.error('Smoke check failed:', err.message);
  process.exit(1);
});
