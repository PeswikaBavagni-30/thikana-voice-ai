/**
 * Road-end labels ("Hyderabad side" / "Bengaluru side"), shared by server and client.
 *
 * The labels are derived from the road's coordinates (labelRoadEnds) and stored in
 * data/road.json as { endA, endB }: endA is the end at points[0], endB at the last point.
 * Travelling "forward" along the polyline means heading towards endB.
 * Nothing else in the app hardcodes a city name: parser cues, clarifying question,
 * answer buttons and spoken text are all built from these labels.
 */

// Major cities on NH44 near the corridor, with spoken/written forms per language.
export const CITIES = {
  Hyderabad: {
    lat: 17.385,
    lon: 78.4867,
    names: ['hyderabad', 'hyd', 'హైదరాబాద్', 'हैदराबाद', 'ஹைதராபாத்', 'ಹೈದರಾಬಾದ್', 'ഹൈദരാബാദ്', 'হায়দ্রাবাদ', 'હૈદરાબાદ', 'ਹੈਦਰਾਬਾਦ'],
  },
  Bengaluru: {
    lat: 12.9716,
    lon: 77.5946,
    names: ['bengaluru', 'bangalore', 'banglore', 'bengalooru', 'బెంగళూరు', 'बेंगलुरु', 'बैंगलोर', 'பெங்களூரு', 'ಬೆಂಗಳೂರು', 'ബെംഗളൂരു', 'বেঙ্গালুরু', 'બેંગલુરુ', 'ਬੰਗਲੌਰ'],
  },
  Nagpur: {
    lat: 21.1458,
    lon: 79.0882,
    names: ['nagpur', 'నాగ్‌పూర్', 'नागपुर', 'நாக்பூர்', 'ನಾಗ್ಪುರ', 'നാഗ്പൂർ', 'নাগপুর', 'નાગપુર', 'ਨਾਗਪੁਰ'],
  },
};

const NEAR_CITY_M = 25000;

function approxMeters(a, b) {
  const kx = 111320 * Math.cos((((a[0] + b[0]) / 2) * Math.PI) / 180);
  return Math.hypot((b[0] - a[0]) * 111320, (b[1] - a[1]) * kx);
}

/**
 * Labels both ends of a road polyline from coordinates.
 * An end within 25 km of a known city takes that city's name; otherwise it takes the
 * city that lies most nearly in the direction the road leaves from that end.
 *
 * @param {[number, number][]} points
 * @returns {{ endA: string, endB: string } | null}
 */
export function labelRoadEnds(points) {
  if (!Array.isArray(points) || points.length < 2) return null;
  const ends = [points[0], points[points.length - 1]];
  const names = Object.keys(CITIES);

  const near = ends.map((end) => {
    let best = null;
    for (const n of names) {
      const d = approxMeters(end, [CITIES[n].lat, CITIES[n].lon]);
      if (d < NEAR_CITY_M && (!best || d < best.d)) best = { n, d };
    }
    return best ? best : null;
  });
  // If both ends are near the same city, only the closer end takes its name.
  if (near[0] && near[1] && near[0].n === near[1].n) {
    near[near[0].d <= near[1].d ? 1 : 0] = null;
  }
  for (let i = 0; i < 2; i += 1) near[i] = near[i]?.n || null;

  const labels = ends.map((end, i) => {
    if (near[i]) return near[i];
    const other = ends[1 - i];
    const out = [end[0] - other[0], end[1] - other[1]];
    const outLen = Math.hypot(...out) || 1;
    let best = null;
    for (const n of names) {
      if (n === near[1 - i]) continue;
      const v = [CITIES[n].lat - end[0], CITIES[n].lon - end[1]];
      const cos = (out[0] * v[0] + out[1] * v[1]) / (outLen * (Math.hypot(...v) || 1));
      if (!best || cos > best.cos) best = { n, cos };
    }
    return best?.n || (i === 0 ? 'Start' : 'End');
  });

  return { endA: `${labels[0]} side`, endB: `${labels[1]} side` };
}

/** Returns the end labels a road carries, or derives them. */
export function roadEndLabels(road) {
  if (road?.endA && road?.endB) return { endA: road.endA, endB: road.endB };
  return labelRoadEnds(road?.points) || { endA: 'Start side', endB: 'End side' };
}

// City-road ends named after a local place: callers say the city or town the road leads to.
// "Silk Board side" on Hosur Road is the Bengaluru (city-centre) end.
const END_ALIASES = {
  'silk board': ['bengaluru', 'bangalore', 'banglore', 'ಬೆಂಗಳೂರು', 'बेंगलुरु'],
  'electronic city': ['hosur', 'e city', 'ecity'],
};

/** All lowercase written forms of the city in a label like "Bengaluru side". */
export function cityWordsForLabel(label) {
  const city = String(label || '').replace(/\s+side$/i, '').trim();
  const entry = Object.entries(CITIES).find(([n]) => n.toLowerCase() === city.toLowerCase());
  if (entry) return entry[1].names;
  return city ? [city.toLowerCase(), ...(END_ALIASES[city.toLowerCase()] || [])] : [];
}

// "<city> side / towards <city>" in each language.
const SIDE_SUFFIXES = [
  'side', 'taraf', 'ki taraf', 'ke taraf', 'ki or', 'wala', 'vaipu', 'pakkam', 'kade', 'bhagam', 'dike', 'baju', 'vall', 'aade',
  'వైపు', 'साइड', 'की तरफ', 'तरफ', 'कडे', 'பக்கம்', 'ಕಡೆ', 'ഭാഗം', 'দিকে', 'બાજુ', 'ਵੱਲ', 'ଆଡେ',
];

/** Parser patterns meaning "towards / on the <city> side". */
export function directionPatternsForLabel(label) {
  const out = [];
  for (const name of cityWordsForLabel(label)) {
    out.push(`towards ${name}`, `${name} direction`);
    for (const s of SIDE_SUFFIXES) out.push(`${name} ${s}`);
  }
  return out;
}
