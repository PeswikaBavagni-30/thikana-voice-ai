# Thikana

**Finds the accident, not the phone.** A voice agent for emergency calls, built for the Scaler × Wispr hackathon.

[Live app](https://thikana-jpw9.onrender.com) · [Pitch deck](docs/pitch-deck.pdf) · [Technical details](docs/DETAILS.md)

> **Prototype.** Calls and ambulances are simulated. Thikana is not connected to 112 or 108. The live app is on free hosting, so the first load can take about a minute.

## The problem

A security guard at a mall sees an accident across the highway. GPS shows where his phone is, not where the accident is. He doesn't know the address, but he can say: *"near the toll gate, on the opposite side."*

Thikana turns that description into a place on the map.

## How it works

1. **The caller describes the place** in their own words.
2. **Thikana asks only what is missing:** road side, direction, flyover, toll.
3. **The caller confirms.** Thikana reads the place back, and a "no" corrects it.
4. **The dispatcher confirms by voice** with Wispr Flow and sends an ambulance. Nothing is confirmed without a person.

## What we built

The APIs give us speech-to-text and a language model. We built the rest:

- **Data:** 46,675 Bengaluru places searched offline, and 20 highway corridors in 6 cities, from OpenStreetMap.
- **Logic:** separates the caller's place from the accident's place, asks about the road near that spot, and ranks ambulances by road time.
- **Fallbacks:** accepts "I don't know", asks again when an answer is unclear, lets the caller interrupt or type, and leaves the final decision to the dispatcher.

**Built with:** Node.js, Express, Socket.IO, Vite, Leaflet, Web Speech API, Wispr Flow, Groq, OpenStreetMap. PostgreSQL is optional.

## Run it

You need Node.js 22.9 or newer.

```bash
npm install
npm --prefix server install
npm --prefix client install
npm run build
npm start
```

Open http://localhost:3000. It runs without any keys. For AI understanding and translation, copy `.env.example` to `.env` and add a Groq key as `GROQ_API_KEY`.

Microphones need HTTPS on a phone, so use the live app or a tunnel when testing with one.

## Try a call

1. Open the app on a laptop in Chrome, click **Start live demo**, then **More → Phone mic**.
2. Scan the QR code with a phone, allow the microphone and tap once.
3. Say: *"I am at M5 ECity Mall. Accident near the Electronic City toll gate, on the opposite side of Hosur Road."*
4. Answer the questions. Try interrupting, or saying "I don't know".
5. On the console, say or type *"Confirm location"*, then *"Send the fastest ambulance"*.

## Tests

`npm test` runs 313 tests; **305 pass and 8 fail**. The 8 cover behaviour we changed on purpose: login is switched off for the demo, and an older question flow was replaced. They have not been updated yet.

## What doesn't work yet

- Place names written in Hindi or Telugu script can be missed or matched to the wrong place. English place names work best.
- We have only tested simulated calls, so accuracy on real, noisy emergency calls is unknown.
- Speech recognition needs an internet connection.
- Map data comes from OpenStreetMap and is more complete in some areas than others.
- Detailed offline place search covers Bengaluru only.
