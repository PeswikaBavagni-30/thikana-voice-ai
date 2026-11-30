# Thikana

**Live demo:** [Dispatcher console](https://thikana-jpw9.onrender.com) · [Driver app](https://thikana-jpw9.onrender.com/driver) (free hosting: the first load can take about a minute)

**Thikana** is a voice-first emergency landmark-resolution and dispatcher-assistance prototype. It helps emergency dispatchers narrow down a caller's approximate location along a highway corridor when the caller cannot provide a formal street address or PIN code.

> **Important Prototype & Safety Disclaimers**
> - **Prototype only:** Thikana is an experimental research and demonstration prototype, not a production emergency dispatch system.
> - **Simulated telephony:** The phone-call workflow (`npm run simulate-call`) is **simulated** via local webhook requests to [server/telephony.js](server/telephony.js) unless an external telephony provider (e.g., Twilio) is explicitly configured and tested. **Thikana is NOT connected to India's real 112 / 108 emergency network.**
> - **OSM data limitations:** OpenStreetMap coverage along Indian corridors is uneven; landmark names, tags, and road connectivity may be incomplete or missing.
> - **Landmark references vs. incident locations:** A resolved landmark pin is a **landmark reference**, not necessarily the caller's exact incident location.
> - **Dispatcher confirmation is required:** Caller speech or caller acknowledgement (`"yes"`) can only move a call to `pending_dispatcher`. Only explicit human dispatcher selection and confirmation transitions a call to `dispatcher_confirmed`.

---

## 1. What Problem Thikana Solves

Emergency callers on highways and peri-urban corridors often describe their location using relative sequences of local landmarks in mixed regional languages—for example: *"Hyderabad side doosre petrol pump ke paas"* or *"Second petrol pump near a school."* Conventional address geocoders fail on ordinals (*2nd petrol pump*), multilingual code-mixing, ASR mishearings (*petrol bank* vs *petrol bunk*), and spatial relationships (*near, at, after, before, opposite, between*).

## 2. How the Caller Describes Their Location

Callers can speak or type descriptions using:
- **Landmark categories:** petrol pumps, schools/colleges, temples, hospitals/clinics, bus stops, junctions/crossroads, and session-saved dispatcher pins.
- **Ordinals:** `1st/pehla/modati`, `2nd/doosra/rendava`, `3rd/teesra/moodava`, etc.
- **Travel direction:** derived from the configured corridor's endpoints (`Bengaluru side` ↔ `Hyderabad side`).
- **Spatial relationships:** `near`, `at`, `after`, `before`, `opposite`, `behind`, and `between`.
- **Soft visual clues:** e.g., `peepal`, `banyan`, `blue house`, `water tank` (used only for tie-breaking/corroboration, never as primary pins).

## 3. How Speech Is Processed

1. **Input modes:** Browser Web Speech API (`SpeechRecognition`, zero-key default), optional server-side STT via Sarvam AI (`SARVAM_API_KEY`) or Whisper (`WHISPER_API_KEY`) on `POST /api/transcribe`, Wispr Flow dictation auto-submit, or direct typing.
2. **N-best rescoring & fuzzy correction:** When multiple ASR alternatives are provided, `/api/parse` picks the parse with the richest landmark/ordinal/relation structure, and `fuzzyCorrect` in [server/parser.js](server/parser.js) corrects common romanized ASR misspellings (e.g., `skhool` → `school`, `tarvatha` → `tarvata`) while protecting common words via a stop-list.
3. **Structured Incident Context:** `parseTranscript()` produces a structured `incidentContext` preserving the original transcript, parsed landmark references, categories, ordinals, relationships, direction, soft clues, urgency flag, supporting landmarks, candidates, evidence used, and clarification history. Optional LLM extraction (`LLM_API_KEY`) in [server/llmParser.js](server/llmParser.js) validates JSON against the strict parser schema and falls back to the offline rule parser on any error or timeout.
4. **Urgency handling:** Emergency keywords (e.g., *saans nahi*, *khoon*, *accident*, *oopiri*) flag the call as `URGENT` in the UI and live-calls panel. Automated spoken first-aid advice remains **disabled** (`FIRST_AID_ENABLED = false` in [client/src/voice/callScript.js](client/src/voice/callScript.js)) because unreviewed medical guidance is a safety risk.

## 4. How Landmarks Are Identified & Classified

The configured corridor is **Dr. Manmohan Singh Flyover** (21.61 km, 346 road geometry points from `17.178787, 78.302789` to `17.321661, 78.431774`, `Bengaluru side` ↔ `Hyderabad side`).

[scripts/fetch_osm.js](scripts/fetch_osm.js) queries OpenStreetMap Overpass for nodes, ways, and relations in the corridor bounding box, normalizes coordinates, deduplicates overlapping POIs, preserves `Unnamed ...` fallbacks without inventing real names, and refuses to overwrite valid `data/road.json` or `data/landmarks.json` on failed or empty fetches.

At load time, [server/dataLoader.js](server/dataLoader.js) projects each landmark onto the road polyline and assigns a relevance classification and explicit role (proximity only—does not prove physical road access or visibility):

| Classification | Distance from road centreline | Runtime Role |
|---|---:|---|
| `roadside` | 0–150 m | Primary candidate eligible (`primary`) |
| `roadside_extended` | >150–400 m | Conditionally primary eligible when corroborated, with added uncertainty (`primary_extended`) |
| `nearby` | >400–800 m | Supporting/anchor reference only—never a primary pin (`supporting`) |
| `contextual` | >800 m | Clarification context only—retained for clarification awareness, never a primary candidate or spatial anchor (`clarification_only`) |

## 5. How the Resolver Ranks Candidates

[server/resolver.js](server/resolver.js) scores primary-eligible candidates (`roadside`, corroborated `roadside_extended`, and session `custom` pins) using non-double-counted evidence factors:
- Landmark category match (+2, or +3 for exact saved custom pin)
- Ordinal match in evaluated direction (+3; strict non-match exclusion when ordinal is specified)
- Explicit travel direction (+1 when direction is specified)
- Relevance class & road proximity (`roadside` +0.5; `roadside_extended` requires corroboration under default `corroborated` policy and receives +150m extra uncertainty)
- Supported spatial relationships (`after`, `before`, `near`, `opposite`, `between`, `behind`) against corridor-eligible anchors (never fabricating opposite-side coordinates or midpoints)
- Clarification answers, optional simulated phone GPS proximity, and soft-clue tie-breaking

The displayed **Match score (0–95)** is the candidate's normalized score share among the top 3 candidates—**not** a calibrated probability of correctness. When no primary-eligible candidate matches, the resolver returns `insufficientEvidence: true` with retained supporting/contextual references and asks for clarification.

## 6. How Clarification Works

[server/clarify.js](server/clarify.js) selects the most useful non-repetitive question using `clarificationHistory` and `askedIds`:
1. If `insufficientEvidence`, explains when a category (e.g., temple) only exists >800 m off-road (`contextual`) and asks for an on-corridor landmark using categories that actually exist on the corridor.
2. Travel direction (`Hyderabad side` vs `Bengaluru side`) when ambiguous.
3. Splitting nearby corridor categories (`temple`, `school`, `hospital`, `bus_stop`, `junction`) only when they actually exist in the corridor and distinguish the top two candidates.
4. Relative order (`before` vs `after`) or side (`my side` vs `opposite side`), or distinct named landmarks (skipping `"Unnamed ..."` duplicates).

## 7. How the Dispatcher Confirms & Hands Off the Location

- **Call-state separation ([server/telephony.js](server/telephony.js)):**
  - `active` → `pending_dispatcher` (caller voice acknowledgement only)
  - `pending_dispatcher` → `dispatcher_confirmed` (**only** via `POST /telephony/dispatcher-confirm/:callSid` with an explicit `candidateId` belonging to that call)
  - `needs_dispatcher` (exceeded `MAX_TURNS`)
  - `dropped` (caller hangup while still `active`, or 30-minute dispatcher review timeout; caller hangup during `pending_dispatcher` preserves the pending review)
- **Live-calls panel ([client/src/components/liveCallsPanel.js](client/src/components/liveCallsPanel.js)):** Dispatchers review the transcript, clues, and candidate evidence, **explicitly select** a candidate radio option, and click **Confirm selected candidate**. Errors from failed confirmations remain visible in the call card.
- **Driver handoff ([client/src/components/bottomBar.js](client/src/components/bottomBar.js), [server/dispatch.js](server/dispatch.js)):** After confirmation, the **Dispatch** card shows the landmark, coordinates, uncertainty (`±radiusMeters`) and short directions. The dispatcher picks an ambulance and clicks **Assign**. Directions never invent the driver's starting point or turn-by-turn steps. Share links (Google Maps, WhatsApp, single-destination driver view) remain as a fallback.

### Driver dashboard (`/driver`)
The ambulance crew opens **http://localhost:3000/driver** (or uses the **Driver app ↗** tab) and picks their unit (AMB-01 to AMB-03). The screen polls every 2 s.
- A new assignment appears with an alert sound and vibration, an URGENT tag when the caller was flagged urgent, a map with the uncertainty circle, directions, **Navigate**, and **Read aloud**.
- The crew taps **Accept job**, then **Mark arrived**. The dispatcher's card updates live: *Assigned → Accepted → Arrived*.
- **Server rules:** for phone calls, only a dispatcher-confirmed location can be assigned, and the server uses its own confirmed record. For locations confirmed directly in the console (no phone call), confirmation is enforced only in the browser; the server accepts the submitted coordinates. A unit can hold only one active job. Status only moves forward. The dispatcher can cancel a job.
- Units and jobs are **simulated and in memory**. Real deployment would push jobs into the 112/108 dispatch system and the vehicle's terminal.

| Endpoint | Purpose |
|---|---|
| `GET /api/units` | Units and availability |
| `POST /api/dispatch/jobs` | Assign `{ unitId, callId? , destination?, directions, urgent }` |
| `POST /api/dispatch/jobs/:id/cancel` | Dispatcher cancels |
| `GET /api/driver/:unitId/job` | Driver's current/latest job |
| `POST /api/driver/jobs/:id/status` | Driver sets `accepted` / `arrived` |

## 8. Setup & Execution

### Prerequisites
- Node.js 20+ and npm (or Docker + Docker Compose)

### Install & Run Locally (zero API keys required)
```bash
# Install server & client dependencies (if not already installed)
cd server && npm install && cd ..
cd client && npm install && npm run build && cd ..

# Start the server (serves built client + API on port 3000)
node server/index.js
```
Open [http://localhost:3000](http://localhost:3000).

Or with Docker:
```bash
docker compose up --build
```

### Useful Scripts & Verification
- `npm test` — Run all Node.js unit and integration tests (`node --test tests/*.test.js`)
- `npm run eval` — Run offline evaluation across 59 multilingual phrases (`tests/eval/cases.json`)
- `node scripts/corridor-report.mjs` — Print road geometry, category counts, and relevance-class summary
- `npm run simulate-call -- hindi` — Simulate a live phone call (`hindi`, `telugu`, `tamil`, `kannada`) against `http://localhost:3000`
- `npm run fetch-data` — Refresh OSM landmarks from Overpass API (preserves existing files if fetch fails or returns empty)
- `node scripts/smoke-check.mjs http://localhost:3000` — Smoke-check a running server

## 9. Repeatable Offline Demo Flow (No External Services Needed)

The dispatcher console has three columns: **Incoming calls** · **Map** · **1 Caller → 2 Location → 3 Dispatch**.

1. `docker compose up --build`, then open http://localhost:3000 (dispatcher) and http://localhost:3000/driver (driver; select *Ambulance 01*). Put them side by side.
2. **Clear match:** under *sample calls* click **Clear match**, or say/type `Hyderabad side doosre petrol pump ke paas`. You'll see clue chips, one candidate with a match score, and the map pin.
3. **Clarification:** click **Ambiguous** (`petrol bunk ke paas`). Thikana asks *"Which direction are you travelling?"*. Click **Hyderabad side**.
4. **Insufficient evidence:** type `mandir ke paas`. You'll see *Not enough evidence*: temples here are >800 m off the road, so no pin is placed.
5. **Confirm and dispatch:** select a candidate, click **✓ Confirm selected location**, choose *Ambulance 01* and click **Assign**. The driver screen beeps and shows the job. Click **Accept job** then **Mark arrived**, and watch the dispatcher timeline update.
6. **Phone call:** run `npm run simulate-call -- hindi`. The call appears under **Incoming calls** as *Needs review*. Pick a candidate, click **Confirm**, then **Open** and **Assign**.

## 10. Current Limitations

- **Single corridor dataset:** OSM data covers the Dr. Manmohan Singh Flyover corridor (`data/road.json` + `data/landmarks.json`).
- **Simulated telephony:** Real PSTN/112 integration requires external provider credentials, KYC/regulatory approval, and live audio testing.
- **No real-world audio benchmark:** Multilingual lexicon coverage beyond Telugu/Hindi/English is experimental and not yet evaluated on live field audio.
- **Road geometry & access:** Distance from road centreline does not guarantee carriageway access, U-turn availability, or physical connectivity.
- **Session-only custom pins & in-memory calls:** Custom landmarks and live call state live in server RAM and reset on restart.

## 11. Environment Variables (all optional)

The app starts with `docker compose up` and shows its main screen with **no `.env` file and no keys**. Copy `.env.example` to `.env` only if you want the optional providers. Placeholder values such as `your_key_here` are treated as unset.

| Variable | Used for | Without it |
|---|---|---|
| `LLM_API_KEY`, `LLM_API_URL`, `LLM_MODEL` | Optional LLM landmark extraction (OpenAI-compatible) | Offline rule parser (`/api/health` → `parser: "offline"`) |
| `SARVAM_API_KEY` | Optional server STT (Sarvam AI, Indic) | Browser Web Speech API; server STT reports key not set (`stt: "none"`) |
| `WHISPER_API_KEY`, `WHISPER_API_URL`, `WHISPER_MODEL` | Optional server STT (Whisper-compatible) | Same as above |
| `PORT` | HTTP port (default 3000) | 3000 |

## 12. Current Test & Evaluation Results

- `npm test`: **86 / 86 passing** (includes 5 driver-dispatch tests).
- `npm run eval`: 59 hand-written, code-mixed phrases:

| Metric | Result |
|---|---|
| Landmark type / ordinal / direction / urgency / full parse | 59/59 · 37/37 · 5/5 · 59/59 · 59/59 |
| Top pin is a plausible landmark type (cases with a pin) | 36/36 |
| Insufficient evidence, so no pin is placed | 23/59 (mostly temple phrases: every mapped temple is >800 m off-road) |
| Pin settled with no clarifying question | 5/59 (all others get a question; e.g. an ordinal with no direction always asks which way) |

These are synthetic phrases, **not** real-world accuracy. The "settled" metric now uses the clarifier's actual decision. The older "confident pin ≥40%" figure (21/59 to 29/59) counted cases where a question would still be asked, so the two numbers are not comparable.

## 13. Hackathon Submission Checklist

- [x] Voice-first core flow works end to end: speak → parse → clarify → dispatcher confirm → driver handoff.
- [x] `docker compose up --build` starts the app on http://localhost:3000 without `.env` or keys.
- [x] `.env.example` lists every environment variable, with placeholders only.
- [x] Pitch deck: [docs/pitch-deck.pdf](docs/pitch-deck.pdf) (source [docs/pitch-deck.html](docs/pitch-deck.html)).
- [x] Push to a **public** GitHub repo with no real keys committed.
- [ ] Record a demo of 3 minutes or less ([PITCH_AND_VIDEO.md](PITCH_AND_VIDEO.md)) and upload it to YouTube as public or unlisted.
- [x] Live link: https://thikana-jpw9.onrender.com

### Real-world scenario check (Nov 2026)
20 unscripted, realistic caller descriptions and call flows were run against the Docker build. They included panicked Hinglish, Telugu-English, Devanagari and Telugu script, ASR mishearings, filler and repeated words, self-corrections, off-road-only landmarks, and garbled phone speech. The checks cover 13 descriptions and 7 call-flow checks, sent as text rather than audio. The first run failed 9. After fixes, and after relaxing some expectations (a dispatcher handoff counts as a pass for two hard cases) and correcting one faulty check, all 20 pass; four descriptions end in dispatcher handoff. That run found and fixed these bugs:
- Ordinals counted off-road (400–800 m) landmarks, so "Bengaluru side first petrol pump" found nothing.
- A landmark the caller gave in answer to "name another landmark" was ignored after an off-road-only description, so the question looped forever. The clarifier now hands the call to the dispatcher after two failed asks.
- Self-corrected directions ("Bengaluru side… no, Hyderabad side") kept the first direction stated.
- Urgency was missed for "collapsed", एक्सीडेंट and ప్రమాదం.
- Picking a named landmark ("LIMS HOSPITAL") in answer to a clarification was not used as evidence.
- The phone bridge counted clarification answers twice.

Known gap: when a phone call is handed to the dispatcher with no location, the closing line still says the location was noted.
