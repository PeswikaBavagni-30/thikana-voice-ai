/**
 * Guesses the caller's language from what they said, so the agent answers in it.
 * Script first (Telugu / Devanagari / Tamil / Kannada / … letters), then romanised words
 * that are common in Indian code-mixed speech ("daggara", "ke paas", "hattira", "pakkathula").
 * Returns a BCP-47 code from LANGS; English when nothing points elsewhere.
 */
const SCRIPTS = [
  [/[\u0C00-\u0C7F]/, 'te-IN'],
  [/[\u0900-\u097F]/, 'hi-IN'], // Devanagari (Hindi; Marathi shares it, Hindi is the safer default)
  [/[\u0B80-\u0BFF]/, 'ta-IN'],
  [/[\u0C80-\u0CFF]/, 'kn-IN'],
  [/[\u0D00-\u0D7F]/, 'ml-IN'],
  [/[\u0980-\u09FF]/, 'bn-IN'],
  [/[\u0A80-\u0AFF]/, 'gu-IN'],
  [/[\u0A00-\u0A7F]/, 'pa-IN'],
  [/[\u0B00-\u0B7F]/, 'or-IN'],
];

const WORDS = {
  'te-IN': ['daggara', 'dagara', 'undi', 'ayyindi', 'jarigindi', 'tarvata', 'taravata', 'pakkana', 'ekkada', 'nenu', 'cheppandi', 'vaipu', 'mundu', 'venaka', 'emi', 'ledu', 'kani', 'andi', 'chesindi', 'velthunna', 'vastunna', 'gudi', 'chettu', 'teliyadu', 'avunu', 'kaadu', 'kadu', 'okaru', 'evaru', 'gayapaddaru', 'gayam', 'debbalu', 'unna', 'unnaru', 'unnanu', 'nunchi', 'chustunna', 'chusanu', 'ade', 'adi', 'idi', 'kindha', 'kinda', 'meeda', 'paina', 'lopala', 'daatina', 'taruvata', 'veltunnayi', 'vastunnayi', 'chestunna', 'takkuva', 'ekkuva', 'malli', 'enti', 'sare', 'ippudu', 'ikkada', 'akkada', 'raktam', 'padipoyadu', 'guddindi'],
  'hi-IN': ['ke', 'paas', 'hai', 'hua', 'mein', 'taraf', 'nahi', 'kya', 'yahan', 'wahan', 'gaya', 'aage', 'peeche', 'saamne', 'bahut', 'jaldi', 'bhejo', 'pata', 'mandir', 'raha', 'haan', 'nahin', 'hoon', 'hain', 'ghayal', 'chot', 'khoon', 'neeche', 'upar', 'andar', 'gaadi', 'abhi', 'yeh', 'woh', 'kar', 'rahi', 'thi', 'tha', 'se', 'wala', 'wali'],
  'kn-IN': ['hattira', 'alli', 'ide', 'aagide', 'naanu', 'illi', 'kade', 'munde', 'hindhe', 'gottilla', 'beku', 'banni', 'swalpa'],
  'ta-IN': ['pakkathula', 'pakkam', 'irukku', 'nadandhuchu', 'naan', 'enga', 'inga', 'anga', 'theriyadhu', 'vandhu', 'romba', 'seekiram', 'kitta'],
};

export function detectCallerLang(text) {
  const t = String(text || '');
  for (const [re, code] of SCRIPTS) if (re.test(t)) return code;
  const words = t.toLowerCase().split(/[^a-z]+/).filter(Boolean);
  let best = 'en-IN';
  let bestHits = 0;
  for (const [code, list] of Object.entries(WORDS)) {
    const hits = words.filter((w) => list.includes(w)).length;
    if (hits > bestHits) { best = code; bestHits = hits; }
  }
  // One stray word ("ke") is not enough to switch away from English in a long English sentence.
  return bestHits >= (words.length > 12 ? 2 : 1) ? best : 'en-IN';
}
