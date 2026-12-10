/**
 * Fuel-station brands. Petrol pumps are the most common highway landmark and usually the most
 * ambiguous ("near the petrol pump" on a road with 25 of them), but every pump carries a big
 * company sign a caller can read. OSM names are mostly the brand ("Indian Oil", "HP", "BP").
 */
const BRANDS = [
  ['Indian Oil', /\b(indian\s*oil|iocl?|indane|indian\s*petrol)\b|इंडियन\s*ऑयल|ఇండియన్\s*ఆయిల్/i],
  ['HP', /\b(hp|h\s*p|hpcl|hindustan\s*petroleum|hindustan)\b|एचपी|హెచ్\s*పి/i],
  ['Bharat Petroleum', /\b(bp|b\s*p|bpcl|bharat\s*petroleum|bharat|bharath)\b|भारत\s*पेट्रोलियम|భారత్/i],
  ['Reliance / Jio-bp', /\b(reliance|jio\s*-?\s*bp|jio)\b/i],
  ['Nayara', /\b(nayara|essar)\b/i],
  ['Shell', /\bshell\b/i],
];

/** Brand of a pump name or of what the caller said; null when unknown. */
export function brandOf(text) {
  const t = String(text || '');
  // "jio-bp" must not read as BP: check Reliance first when it is present.
  if (/\bjio\b/i.test(t)) return 'Reliance / Jio-bp';
  for (const [name, re] of BRANDS) if (re.test(t)) return name;
  return null;
}

/** Distinct brands among candidate pumps, most frequent first. */
export function brandsAmong(pumps) {
  const n = {};
  for (const p of pumps) {
    const b = brandOf(p.name);
    if (b) n[b] = (n[b] || 0) + 1;
  }
  return Object.entries(n).sort((a, b) => b[1] - a[1]).map(([b]) => b);
}
