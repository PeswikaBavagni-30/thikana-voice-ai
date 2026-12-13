# Thikana: technical details

> Background reference written during development. The [README](../README.md) is the current summary.

**Live demo:** [Dispatcher console](https://thikana-jpw9.onrender.com) · [Driver app](https://thikana-jpw9.onrender.com/driver) (free hosting: the first load can take about a minute)

**Thikana** is a voice-first emergency location system. A caller who cannot give an address says what they see ("Hyderabad side doosre petrol pump ke paas", "near Silk Board signal"), in their own language. Thikana turns that into a pin on the map, asks short clarifying questions when it is unsure, and hands a dispatcher-confirmed location to an ambulance and to a (simulated) 112 receiver.

> **Prototype & safety disclaimers**
> - **Not connected to 112 / 108.** Incident packets go to a built-in mock ERSS receiver (`/erss`), or to a URL you configure. Nothing here claims a live emergency-network connection.
> - **Real phone calls are optional** (Twilio, works on a free trial). Without it, calls come from the caller web app or the simulator.
> - **A pin is a landmark reference, not the exact incident spot.** Every pin carries an uncertainty radius.
> - **Only a human dispatcher confirms.** A caller saying "yes" moves a call to `pending_dispatcher`; only the dispatcher's explicit choice makes it `dispatcher_confirmed`.
> - **OpenStreetMap data is uneven.** Generated city roads start as "needs review" until someone checks them in `/admin`.

---

## Contents
1. [What problem Thikana solves](#1-what-problem-thikana-solves) · 2. [How callers describe a location](#2-how-callers-describe-a-location) · 3. [Speech](#3-speech) · 4. [Roads and landmarks](#4-roads-and-landmarks) · 5. [Ranking](#5-how-the-resolver-ranks-candidates) · 6. [Clarification](#6-how-clarification-works) · 7. [Confirm and hand off](#7-confirm-dispatch-and-hand-off)
8. [Screens](#8-screens) · 9. [Run it](#9-run-it) · 10. [Demo script](#10-demo-script-5-minutes) · 11. [Configuration](#11-configuration) · 12. [Architecture](#12-architecture) · 13. [Tests and evaluation](#13-tests-and-evaluation) · 14. [Limitations](#14-limitations)

---

## 1. What problem Thikana solves

Emergency callers on highways and city arterials describe where they are with relative landmarks in mixed languages: *"Hyderabad side doosre petrol pump ke paas"*, *"rendava petrol bunk daggara"*, *"bike fell near Silk Board signal"*. Address geocoders fail on ordinals (*2nd petrol pump*), code-mixing, speech-recognition mishearings (*petrol bank* for *petrol bunk*) and spatial words (*near, after, before, opposite, between*). Thikana is built for exactly those descriptions.

## 2. How callers describe a location

- **Landmark categories:** petrol pumps, schools/colleges, temples, hospitals/clinics, bus stops, junctions, and dispatcher-saved pins.
- **Named places:** "Silk Board", "Tambaram bus stop", "Andheri station", found in the loaded roads first, then (optionally) Photon/Nominatim.
- **Ordinals:** `1st/pehla/modati`, `2nd/doosra/rendava`, `3rd/teesra/moodava` …
- **Travel direction:** each road's own end labels (`Bengaluru side` ↔ `Hyderabad side`, `Silk Board side` ↔ `Electronic City side`).
- **Spatial relations:** `near`, `at`, `after`, `before`, `opposite`, `behind`, `between`.
- **Soft clues:** `peepal`, `water tank`, `blue house`, used only to break ties.

## 3. Speech

| Path | How it works |
|---|---|
| Browser | Web Speech API (no key), Wispr Flow dictation, or typing |
| Server speech-to-text | `POST /api/transcribe`. **Whisper** first for Hindi/English, **Bhashini** first for other Indian languages, Sarvam last; falls back to the next provider on failure. The browser converts recordings to 16 kHz WAV. |
| Spoken replies | **Bhashini TTS**, then Sarvam, then the browser's own voices |
| Phone calls | Twilio's recogniser, or record each turn and transcribe it with Whisper/Bhashini (`TELEPHONY_STT`) |

The parser ([server/parser.js](../server/parser.js)) rescores N-best alternatives, fixes common romanised mishearings, and produces a structured incident context. Optional LLM extraction ([server/llmParser.js](../server/llmParser.js)) is schema-validated and falls back to the rule parser. Urgency words (*saans nahi*, *khoon*, *accident*, *oopiri*, एक्सीडेंट, ప్రమాదం) flag the call URGENT. Spoken first-aid advice is deliberately **off**: unreviewed medical guidance is a safety risk.

## 4. Roads and landmarks

Thikana works on **corridors**: a road polyline plus the landmarks along it.

- **Default:** Dr. Manmohan Singh Flyover, Hyderabad (21.6 km, 168 landmarks).
- **20 seeded city roads** across Hyderabad, Bengaluru (Hosur Road, Airport Road, Tumakuru Road, Mysuru Road, Outer Ring Road), Chennai (GST Road, OMR, NH48), Mumbai (Western and Eastern Express Highways, Expressway), Delhi NCR (NH48, NH44, DND) and Pune. `npm run seed-cities` rebuilds them.
- **Any other road in India** can be added in `/admin` from two place names: OSRM traces the road, Overpass fetches landmarks within 1.5 km, and the corridor is live immediately (max 80 km).

**Which road is the caller on?** In order: phone GPS → a road name or alias they said ("hosur road", "flyover") → a direction label they used → a named place that sits on exactly one road → the only loaded road → otherwise Thikana asks *"Which road are you on?"*.

Each landmark is projected onto the road and classified by distance (proximity only, not proof of access):

| Class | Distance from road | Role |
|---|---:|---|
| `roadside` | 0–150 m | Can be the pin |
| `roadside_extended` | 150–400 m | Can be the pin when corroborated, with extra uncertainty |
| `nearby` | 400–800 m | Supporting anchor only |
| `contextual` | > 800 m | Clarification context only |

## 5. How the resolver ranks candidates

[server/resolver.js](../server/resolver.js) scores eligible landmarks on category match, ordinal in the travel direction, direction, road proximity, spatial relations to anchors, clarification answers, phone GPS, and soft clues. The **match score (0–95)** compares the top candidates with each other; it is not a probability. If nothing eligible matches, the resolver says *insufficient evidence* and asks instead of guessing.

## 6. How clarification works

[server/clarify.js](../server/clarify.js) asks the single most useful question it has not asked yet: which road, which direction, "is there a school or hospital nearby?", which named landmark, before/after, or another landmark.

Three cases get special handling because they are where callers most often stall:
- **"Near the petrol pump" on a road with 25 pumps:** Thikana asks *"Which company is the petrol pump: Indian Oil, HP or Bharat Petroleum? Look at the big sign."* The answer keeps only that brand's pumps; "don't know" carries on without filtering.
- **A name that exists in two places** ("Chaitanya Hospital" in Bengaluru twice and in Pune): Thikana never picks silently. It asks *"Which one: Chaitanya Hospital (Airport Road NH44, 7 km from Hebbal, Bengaluru), or … (Wakad–Dehu Road, Pune)?"*, understands "pune wala" or "the second one", and offers the next match if the caller says no. An unclear answer goes to the dispatcher with every match listed.
- **A road Thikana does not have yet:** the call card shows **➕ Add this road**, which opens `/admin` pre-filled with the place the caller named. After two failed asks the call goes to the dispatcher with an honest closing line ("a dispatcher will speak to you right away").

## 7. Confirm, dispatch and hand off

- **Call states** ([server/telephony.js](../server/telephony.js)): `active` → `pending_dispatcher` (caller agreed) → `dispatcher_confirmed` (only via `POST /telephony/dispatcher-confirm/:callSid` with a candidate of that call). Also `needs_dispatcher` and `dropped`.
- **Dispatch** ([server/dispatch.js](../server/dispatch.js)): the dispatcher assigns a free ambulance. For calls, the server uses its own confirmed record; for console-only jobs it accepts only landmark ids it knows. One active job per unit; status only moves forward.
- **Tracking** ([server/tracking.js](../server/tracking.js)): the driver's phone GPS (or "Simulate drive") moves the ambulance on every screen, with ETA along the road.
- **112 handoff** ([server/handoff.js](../server/handoff.js)): a signed `thikana.incident/v1` packet (caller number hashed) on confirmation, assignment and each status change, sent to the mock receiver `/erss` or to `HANDOFF_URL` with retries.
- **Audit log** ([server/events.js](../server/events.js)): every call, confirmation, job and handoff is an append-only event.

## 8. Screens

| URL | Who | What |
|---|---|---|
| `/` | Dispatcher | Incoming calls · map · caller/location/dispatch panels. **🎬 Demo** button: load 3 demo callers, or reset every screen |
| `/call` | Caller (phone browser) | Pick a language, talk or type, share GPS, then watch the ambulance come. Open it from **Caller QR** |
| `/driver` | Ambulance crew | Job alert, map, Accept → Arrived, GPS sharing, "Simulate drive" for indoor demos |
| `/erss` | Mock 112 receiver | Incident packets as they arrive, signature checked |
| `/analytics` | Dispatcher / lead | Calls by language, road and outcome; located-by-voice rate; time to location, dispatch and arrival; **real-audio evaluation** |
| `/admin` | Admin | Every road by city, map preview, add a road anywhere in India, mark generated roads reviewed |

Login is off by default. With `AUTH_ENABLED=true` the PINs are dispatcher **1122**, driver **3344**, admin **9900** (change them in `.env`).

## 9. Run it

**Prerequisites:** Node.js **22.9+** (so `npm start` can read `.env`) and npm. Or Docker.

```bash
cd server && npm install && cd ..
cd client && npm install && cd ..
npm install            # root: test + e2e tooling
npm run build          # builds the client into client/dist
npm start              # http://localhost:3000, reads .env if present
```

No `.env` and no keys are needed for the core demo. To add providers: `cp .env.example .env` and fill in what you have.

With Docker (adds Postgres + PostGIS, so calls and the audit log survive restarts):
```bash
docker compose up --build
```

**Before a demo, run `npm run preflight`** (add `-- --live` to test your keys). It lists what is ready, what has a fallback, and what to fix.

### Scripts

| Command | What it does |
|---|---|
| `npm start` / `npm run dev` | Server (dev: restart on change) |
| `npm run build` | Build the client |
| `npm test` | 313 unit and integration tests (no internet) |
| `npm run e2e` | 7 browser tests in your installed Edge (`E2E_BROWSER=chrome` for Chrome) |
| `npm run eval` | Typed-text evaluation on 59 labelled code-mixed phrases |
| `npm run eval:audio` | Real-audio evaluation on recordings in `eval/audio` (needs a speech key) |
| `npm run preflight` | Demo-day readiness check |
| `npm run phone -- status \| setup \| ring <number>` | Twilio phone line |
| `npm run seed-cities` | Rebuild the 20 city roads from OSM (skips existing) |
| `npm run simulate-call -- hindi` | Simulated phone call against a running server |

## 10. Demo script (5 minutes)

**Setup (before judges arrive):** `npm run preflight` · open `/`, `/driver?unit=AMB-01`, `/erss` and `/analytics` side by side · open every screen once while online, which caches the map tiles so a Wi-Fi drop does not blank the maps · **🎬 Demo → Reset everything**.

1. **The problem (30 s).** "Callers don't know addresses. They say *doosre petrol pump ke paas*."
2. **A judge calls (90 s).** Click **Caller QR**, the judge scans it with their phone, picks a language and speaks. Or click **Ring my phone** for a real call. The call appears live under *Incoming calls* with the words as they are spoken; Thikana asks one or two questions and reads the place back.
3. **Any city (30 s).** Ask the judge to describe a place in Bengaluru, Chennai or Mumbai ("near Silk Board signal", "GST road Tambaram bus stop"). Thikana picks the right road from what they said.
4. **The human decides (45 s).** Select the candidate, **Confirm**, choose an ambulance, **Assign**. The driver screen beeps; **Accept**, then **Simulate drive**: the ambulance moves on the dispatcher map and on the caller's phone, with ETA.
5. **112 handoff (20 s).** Show `/erss`: signed incident packets for confirm, assign and each status change. "Mock receiver: we do not claim a 112 connection."
6. **Proof (45 s).** `/analytics`: located-by-voice rate and time to location. Then the real-audio panel: Whisper vs Bhashini on real recorded voices, and how much speech recognition costs compared with typed text.
7. **Scale (20 s).** `/admin`: 21 roads in 6 cities; generate a new road live from two place names.

If anything fails mid-demo: **🎬 Demo → Load 3 demo calls** fills the console with a Hindi, a Telugu and a Bengaluru caller in seconds.

## 11. Configuration

Everything is optional; `.env.example` documents every variable. Placeholder values like `your_key_here` are ignored.

| Area | Variables | Without them |
|---|---|---|
| Speech-to-text | `WHISPER_API_KEY` (+ `WHISPER_API_URL`, `WHISPER_MODEL`), `BHASHINI_USER_ID`, `BHASHINI_API_KEY`, `STT_PROVIDER` | Browser speech recognition |
| Spoken replies | Bhashini keys (or `SARVAM_API_KEY`) | Browser voices |
| Phone line | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`, `TELEPHONY_STT` | Caller app + simulator |
| Public HTTPS | `PUBLIC_URL` (e.g. `npx cloudflared tunnel --url http://localhost:3000`) | Phones cannot use mic/GPS on `/call`; Twilio cannot reach the server |
| Database | `DATABASE_URL` (docker-compose sets it) | In memory; resets on restart |
| Login | `AUTH_ENABLED`, `AUTH_SECRET`, `DISPATCHER_PIN`, `DRIVER_PIN`, `ADMIN_PIN` | Open console |
| Place search | `GEOCODER=auto\|local\|off`, `PHOTON_URL` | `auto`: loaded roads, then Nominatim (India only, 1 req/s) |
| 112 handoff | `HANDOFF_URL`, `HANDOFF_SECRET` | Mock receiver at `/erss` |
| Map tiles | `TILE_URL`, `TILE_CACHE_DIR`, `TILES_OFFLINE=true` | OSM tiles, cached on first view in `data/tiles` |
| LLM parser | `LLM_API_KEY`, `LLM_API_URL`, `LLM_MODEL` | Rule parser |

### Real phone line on a Twilio free trial
1. Sign up at twilio.com, take the trial number, verify your own mobile (*Phone Numbers → Verified Caller IDs*).
2. Start a tunnel and set `PUBLIC_URL`; add the three `TWILIO_*` values; `npm start`.
3. `npm run phone -- setup` points the number at Thikana. Then call it, or use **Ring my phone** in the Caller QR window.

Trial limits: callers hear a short Twilio message and press a key first; Thikana can only ring verified numbers. Every webhook is checked against Twilio's signature. With `TELEPHONY_STT=whisper` each turn is recorded, transcribed with your Whisper key, and deleted from Twilio straight away.

## 12. Architecture

One Node.js process (Express + Socket.IO) with clear modules, and a Vite single-page client:

```
callers ── /call (web) ──┐            ┌── /driver  (Socket.IO room unit:<id>)
          Twilio phone ──┼─ telephony ┤
          simulator    ──┘   (state   ├── /        (dispatchers room)
                            machine)  └── /erss, /analytics, /admin
                               │
  locator: corridor detection → parser → resolver → clarifier
           geocoder (local roads → Photon → Nominatim)
                               │
  dispatch ─ tracking (ETA) ─ handoff (signed packets → /erss or HANDOFF_URL)
                               │
  event bus ─ audit log ─ store (memory or Postgres, write-through) ─ realtime
```

Key files: [server/index.js](../server/index.js) (routes), [server/telephony.js](../server/telephony.js), [server/locator.js](../server/locator.js), [server/corridors.js](../server/corridors.js), [server/geocode.js](../server/geocode.js), [server/stt.js](../server/stt.js), [server/bhashini.js](../server/bhashini.js), [server/phoneLine.js](../server/phoneLine.js), [server/analytics.js](../server/analytics.js), [server/audioEval.js](../server/audioEval.js), [server/corridorGenerator.js](../server/corridorGenerator.js), [server/store.js](../server/store.js).

## 13. Tests and evaluation

- `npm test`: **305 of 313** passing (see the README for the other 8). Covers parser, resolver, clarifier, call state machine, dispatch rules, auth, realtime, caller app, tracking, signed handoff, Whisper/Bhashini fallback, corridor detection, corridor generation, analytics, the real-audio pipeline, Twilio signatures (checked against Twilio's published example) and the tile cache. No internet: fake servers stand in for every provider.
- `npm run e2e` runs in a real browser. Caller app → dispatcher confirm → assign → driver accept/arrive → 112 packets → analytics → admin → reset.
- `npm run eval` (typed text, 59 hand-written code-mixed phrases in 10 languages):

| Metric | Result |
|---|---|
| Landmark type / ordinal / direction / urgency / full parse | 59/59 · 37/37 · 5/5 · 59/59 · 59/59 |
| Top pin is a plausible landmark type (cases with a pin) | 36/36 |
| No pin, insufficient evidence | 23/59 (mostly temple phrases: every mapped temple is > 800 m off-road) |
| Pin settled with no clarifying question | 5/59 (the rest ask one question, e.g. which direction) |

These are synthetic phrases, **not** real-world accuracy. Real-world accuracy comes from **`/analytics → Real-audio evaluation`**: record real voices, and Thikana scores each speech provider separately against the same phrase typed.

### Real-world checks that found bugs
Unscripted runs found and fixed, among others: ordinals counting off-road landmarks; a "name another landmark" loop; self-corrected directions; missed urgency in Devanagari/Telugu script; the closing line claiming a location was noted when it was not; "flyover … Shamshabad side" being sent to the Outer Ring Road; filler words ("kuch samajh nahi aa raha") and single letters in place names ("B T M Layout" vs "bike") matching as places.

## 14. Limitations

- **Not 112.** Handoff goes to a mock receiver; a real deployment needs state ERSS integration and approvals.
- **Twilio trial:** US number, trial message, verified numbers only. An Indian number needs KYC.
- **Real-audio accuracy** depends on recordings you collect; the typed-text eval is synthetic.
- **Generated roads** are OSM data, marked "needs review" until a person checks them.
- **Road distance ≠ access:** being 100 m from the road does not prove a carriageway, U-turn or gate.
- **Memory mode** resets on restart; use Postgres (docker-compose) to keep calls and the audit log.
- **Map tiles** are cached only for areas someone has viewed: rehearse once online before an offline demo.
