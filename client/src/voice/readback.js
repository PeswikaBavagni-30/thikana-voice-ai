/**
 * The final read-back in the caller's language. Place names stay as said / mapped; the
 * sentence around them is localised. Unknown languages fall back to English.
 *
 * parts: { you: {kind:'at', name}|{kind:'same'}|{kind:'elsewhere'}|null, place, road, opposite,
 *          towards, extra, unconfirmed: string[], anchor: {rel:'before'|'after', name, near}|null }
 */
const T = {
  'en-IN': {
    rel: { before: 'The accident is just before', after: 'The accident is just after' },
    at: (n) => `You are at ${n}. `, same: 'You are at the accident spot. ', elsewhere: 'You are not at the accident spot. ',
    lead: (you) => (you ? 'The accident is near' : 'So the accident is near'),
    on: (r) => ` on ${r}`, opposite: ', on the opposite side of the road', towards: (d) => `, traffic going towards ${d}`,
    extra: (e) => ` You also mentioned: ${e}.`, notConfirmed: (l) => ` Not confirmed: ${l}.`, ask: ' Is that correct?',
    anchor: (a, opp, d) => `${a.near ? `You are near ${a.near}. ` : ''}The accident is ${opp ? 'on the opposite side of the road, ' : ''}${a.rel === 'before' ? 'just before' : 'just after'} ${a.name}, towards ${d}.`,
    items: { 'a second landmark': 'a second landmark', 'side of the road': 'side of the road', 'before or after the landmark': 'before or after the landmark', 'direction of travel': 'direction of travel', 'whether the caller is at the incident spot': 'whether you are at the accident spot', 'another landmark': 'another landmark' },
  },
  'te-IN': {
    relPlace: { before: (p) => ` ${p} ki konchem mundu jarigindi`, after: (p) => ` ${p} ki konchem taruvata jarigindi` },
    at: (n) => `Meeru ${n} lo unnaru. `, same: 'Meeru accident jarigina chote unnaru. ', elsewhere: 'Meeru accident jarigina chota lederu. ',
    lead: () => 'Accident',
    on: (r) => ` ${r} meeda`, opposite: ', road ki avatali vaipu', towards: (d) => `, ${d} vaipu velle traffic lo`,
    place: (p) => ` ${p} daggara jarigindi`,
    extra: (e) => ` Meeru inka cheppindi: ${e}.`, notConfirmed: (l) => ` Confirm kaanivi: ${l}.`, ask: ' Idi correct aa?',
    anchor: (a, opp, d) => `${a.near ? `Meeru ${a.near} daggara unnaru. ` : ''}Accident ${opp ? 'road ki avatali vaipu, ' : ''}${a.name} ki ${a.rel === 'before' ? 'konchem mundu' : 'konchem taruvata'}, ${d} vaipu jarigindi.`,
    items: { 'a second landmark': 'inko landmark', 'side of the road': 'road e vaipu', 'before or after the landmark': 'landmark ki mundaa venakaa', 'direction of travel': 'traffic direction', 'whether the caller is at the incident spot': 'meeru accident chote unnara ledha', 'another landmark': 'inko landmark' },
  },
  'hi-IN': {
    relPlace: { before: (p) => ` ${p} se thoda pehle hua hai`, after: (p) => ` ${p} se thoda baad hua hai` },
    at: (n) => `Aap ${n} par hain. `, same: 'Aap accident wali jagah par hain. ', elsewhere: 'Aap accident wali jagah par nahi hain. ',
    lead: () => 'Accident',
    on: (r) => ` ${r} par`, opposite: ', road ke doosri taraf', towards: (d) => `, ${d} ki taraf jaane wale traffic mein`,
    place: (p) => ` ${p} ke paas hua hai`,
    extra: (e) => ` Aapne yeh bhi bataya: ${e}.`, notConfirmed: (l) => ` Confirm nahi hua: ${l}.`, ask: ' Kya yeh sahi hai?',
    anchor: (a, opp, d) => `${a.near ? `Aap ${a.near} ke paas hain. ` : ''}Accident ${opp ? 'road ke doosri taraf, ' : ''}${a.name} se ${a.rel === 'before' ? 'thoda pehle' : 'thoda baad'}, ${d} ki taraf hua hai.`,
    items: { 'a second landmark': 'koi doosra landmark', 'side of the road': 'road ki kaun si taraf', 'before or after the landmark': 'landmark se pehle ya baad', 'direction of travel': 'traffic ki disha', 'whether the caller is at the incident spot': 'aap accident wali jagah par hain ya nahi', 'another landmark': 'koi aur landmark' },
  },
  'kn-IN': {
    relPlace: { before: (p) => ` ${p} ಗೆ ಸ್ವಲ್ಪ ಮುಂಚೆ ಆಗಿದೆ`, after: (p) => ` ${p} ನ ಸ್ವಲ್ಪ ನಂತರ ಆಗಿದೆ` },
    at: (n) => `ನೀವು ${n} ನಲ್ಲಿ ಇದ್ದೀರಿ. `, same: 'ನೀವು ಅಪಘಾತದ ಜಾಗದಲ್ಲೇ ಇದ್ದೀರಿ. ', elsewhere: 'ನೀವು ಅಪಘಾತದ ಜಾಗದಲ್ಲಿ ಇಲ್ಲ. ',
    lead: () => 'ಅಪಘಾತ',
    on: (r) => ` ${r} ನಲ್ಲಿ`, opposite: ', ರಸ್ತೆಯ ಆಚೆ ಬದಿಯಲ್ಲಿ', towards: (d) => `, ${d} ಕಡೆ ಹೋಗುವ ದಾರಿಯಲ್ಲಿ`,
    place: (p) => ` ${p} ಹತ್ತಿರ ಆಗಿದೆ`,
    extra: (e) => ` ನೀವು ಹೇಳಿದ್ದು: ${e}.`, notConfirmed: (l) => ` ಖಚಿತವಾಗಿಲ್ಲ: ${l}.`, ask: ' ಇದು ಸರಿಯೇ?',
    anchor: (a, opp, d) => `${a.near ? `ನೀವು ${a.near} ಹತ್ತಿರ ಇದ್ದೀರಿ. ` : ''}ಅಪಘಾತ ${opp ? 'ರಸ್ತೆಯ ಆಚೆ ಬದಿಯಲ್ಲಿ, ' : ''}${a.name} ${a.rel === 'before' ? 'ಸ್ವಲ್ಪ ಮುಂಚೆ' : 'ಸ್ವಲ್ಪ ನಂತರ'}, ${d} ಕಡೆ ಆಗಿದೆ.`,
    items: { 'a second landmark': 'ಇನ್ನೊಂದು ಗುರುತು', 'side of the road': 'ರಸ್ತೆಯ ಯಾವ ಬದಿ', 'before or after the landmark': 'ಗುರುತಿನ ಮುಂಚೆಯಾ ನಂತರವಾ', 'direction of travel': 'ವಾಹನಗಳ ದಿಕ್ಕು', 'whether the caller is at the incident spot': 'ನೀವು ಅಪಘಾತದ ಜಾಗದಲ್ಲಿದ್ದೀರಾ', 'another landmark': 'ಇನ್ನೊಂದು ಗುರುತು' },
  },
  'ta-IN': {
    relPlace: { before: (p) => ` ${p} க்கு சற்று முன் நடந்தது`, after: (p) => ` ${p} க்கு சற்று பின் நடந்தது` },
    at: (n) => `நீங்கள் ${n} இல் இருக்கிறீர்கள். `, same: 'நீங்கள் விபத்து நடந்த இடத்திலேயே இருக்கிறீர்கள். ', elsewhere: 'நீங்கள் விபத்து நடந்த இடத்தில் இல்லை. ',
    lead: () => 'விபத்து',
    on: (r) => ` ${r} இல்`, opposite: ', சாலையின் எதிர்ப் பக்கத்தில்', towards: (d) => `, ${d} பக்கம் போகும் வழியில்`,
    place: (p) => ` ${p} அருகில் நடந்தது`,
    extra: (e) => ` நீங்கள் சொன்னது: ${e}.`, notConfirmed: (l) => ` உறுதியாகவில்லை: ${l}.`, ask: ' இது சரியா?',
    anchor: (a, opp, d) => `${a.near ? `நீங்கள் ${a.near} அருகில் இருக்கிறீர்கள். ` : ''}விபத்து ${opp ? 'சாலையின் எதிர்ப் பக்கத்தில், ' : ''}${a.name} ${a.rel === 'before' ? 'க்கு சற்று முன்' : 'க்கு சற்று பின்'}, ${d} பக்கம் நடந்தது.`,
    items: { 'a second landmark': 'இன்னொரு அடையாளம்', 'side of the road': 'சாலையின் எந்தப் பக்கம்', 'before or after the landmark': 'அடையாளத்துக்கு முன்பா பின்பா', 'direction of travel': 'வாகனங்கள் போகும் திசை', 'whether the caller is at the incident spot': 'நீங்கள் விபத்து இடத்தில் இருக்கிறீர்களா', 'another landmark': 'இன்னொரு அடையாளம்' },
  },
};

export function buildReadback(parts, lang = 'en-IN') {
  const t = T[lang] || T['en-IN'];
  const nc = (parts.unconfirmed || []).map((i) => t.items[i] || i);
  const tail = `${nc.length ? t.notConfirmed(nc.join(', ')) : ''}${t.ask}`;
  if (parts.anchor) return `${t.anchor(parts.anchor, parts.opposite, parts.towards || '')}${tail}`;
  const you = parts.you?.kind === 'at' ? t.at(parts.you.name) : parts.you?.kind === 'same' ? t.same : parts.you?.kind === 'elsewhere' ? t.elsewhere : '';
  const road = parts.road ? t.on(parts.road) : '';
  const opp = parts.opposite ? t.opposite : '';
  const dir = parts.towards ? t.towards(parts.towards) : '';
  const extra = parts.extra ? t.extra(parts.extra) : '';
  // English: "…near the X on Road, opposite, towards." Others: "Accident Road meeda, opposite, towards, X daggara jarigindi."
  const r = parts.relation;
  const body = t.place
    ? `${t.lead(you)}${road}${opp}${dir},${(r && t.relPlace?.[r]) ? t.relPlace[r](parts.place) : t.place(parts.place)}.`
    : `${(r && t.rel?.[r]) || t.lead(you)} ${parts.place}${road}${opp}${dir}.`;
  return `${you}${body}${extra}${tail}`;
}
