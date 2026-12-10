/**
 * Dispatcher voice commands (spoken with Wispr Flow into the command bar, or typed).
 * Turns one utterance into a list of actions, in order:
 *   "confirm location and assign ambulance A"
 *   "move the pin 200 metres towards Silk Board, then confirm"
 *   "zoom to the pin" · "not right" · "cancel the job" · "new call" · "find location"
 * Pure function: no DOM, so it can be tested.
 */
const NUM_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, hundred: 100, fifty: 50 };

function toMeters(numStr, unit) {
  let n = Number(numStr);
  if (!Number.isFinite(n)) n = NUM_WORDS[String(numStr).toLowerCase()] ?? NaN;
  if (!Number.isFinite(n)) return null;
  if (/^k/i.test(unit || '')) n *= 1000;
  return Math.round(n);
}

function parseOne(raw) {
  const t = raw.toLowerCase().replace(/[.!?]+$/, '').trim();
  if (!t) return null;
  if (/\b(not right|wrong (place|pin|location)|incorrect|that'?s wrong)\b/.test(t)) return { type: 'notRight' };
  if (/\b(new call|next call|reset|clear (the )?(screen|call)|start over)\b/.test(t)) return { type: 'newCall' };
  if (/\bcancel\b/.test(t)) return { type: 'cancelJob' };
  if (/\bfind (the )?location\b|\blocate\b/.test(t)) return { type: 'find' };
  if (/\b(zoom|focus|show (me )?(the )?(pin|location|incident))\b/.test(t)) return { type: 'zoom' };

  const move = t.match(/\b(?:move|shift|push|drag)\b.*?(\d+(?:\.\d+)?|one|two|three|four|five|fifty|hundred)\s*(km|kilomet\w*|m\b|met\w*)?\s*(?:towards?|to|in the direction of)\s+(.+)$/);
  if (move) {
    const meters = toMeters(move[1], move[2]);
    if (meters) return { type: 'movePin', meters: Math.min(meters, 3000), towards: move[3].replace(/\s+side$/, '').trim() };
  }

  if (/\b(assign|send|dispatch)\b/.test(t)) {
    const letter = t.match(/\b(?:ambulance|unit|amb)\s+([a-z]|\d{1,2})\b/);
    if (letter) return { type: 'assign', unit: letter[1].toUpperCase() };
    return { type: 'assign', unit: null }; // the recommended one
  }
  if (/\b(confirm|lock (it|the pin|location)|yes,? that'?s (it|correct|right)|correct location)\b/.test(t)) return { type: 'confirm' };
  return { type: 'unknown', text: raw.trim() };
}

/** "confirm location and assign ambulance A" → [{type:'confirm'}, {type:'assign', unit:'A'}] */
export function parseCommands(text) {
  return String(text || '')
    .split(/\s*(?:,|;|\band then\b|\bthen\b|\band\b|\.\s)\s*/i)
    .map(parseOne)
    .filter(Boolean);
}
