# Thikana — Pitch Deck & 3-Minute Video Script

## Pitch deck

The deck source is [docs/pitch-deck.html](docs/pitch-deck.html) and the exported PDF is [docs/pitch-deck.pdf](docs/pitch-deck.pdf), 10 slides.
It covers the problem and solution, users, how it works, honest evaluation numbers, addressable market, third-party dependencies with their cost and availability risks, the go-to-market plan, and what is real versus simulated.

To regenerate the PDF after editing the HTML on Windows:

```bash
"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" --headless --no-pdf-header-footer \
  --print-to-pdf="docs/pitch-deck.pdf" "file:///<absolute path>/docs/pitch-deck.html"
```

On other systems, open the HTML file in Chrome and use Print → Save as PDF with margins set to None.

Check these before submitting:
- Add your own sourced figures for ERSS-112 or 108 call volumes on the market slide. The deck deliberately quotes only the MoRTH 2022 road-accident numbers. Confirm those numbers too before presenting.
- The PDF must be no more than 30 pages and 10 MB. The current export is 10 pages and about 110 KB.

## 3-minute video script (must be ≤ 3:00 and uploaded to YouTube as public or unlisted)

**Setup before recording:** open the dispatcher console (`http://localhost:3000`) on the left two-thirds of the screen and the driver app (`http://localhost:3000/driver`, *Ambulance 01*) in a narrow window on the right. Turn the volume on so the driver's job alert is audible.

| Time | Screen | What to say or do |
| --- | --- | --- |
| 0:00–0:20 | Title slide | "On Indian highways, callers don't know an address. They say: 'doosre petrol pump ke baad, school ke paas'. Dispatchers lose minutes working out where they are." |
| 0:20–0:30 | Terminal `docker compose up`, then the console | "Thikana runs with one command and needs no API keys. Calls on the left, map in the middle, and the dispatcher's three steps on the right." |
| 0:30–1:10 | **Live voice**: click **Start voice call** and say *"Hyderabad side doosre petrol pump ke paas"* | Show the read-back, the clue chips (➜ Hyderabad side · ⛽ 2nd petrol pump), the candidate card and the map pin. |
| 1:10–1:30 | Say *"Second petrol pump near a school"* | Thikana asks "Which direction are you travelling?" Answer by voice and watch the candidates update. |
| 1:30–1:45 | Type *"mandir ke paas"* | **Not enough evidence**: temples are more than 800 m off the road, so no pin is placed and the caller is asked for a roadside landmark. |
| 1:45–2:15 | Back on the clear match: **✓ Confirm selected location** → choose *Ambulance 01* → **Assign** | The driver app beeps and shows the job. Tap **Accept job**; the dispatcher's timeline turns to *Accepted*. Tap **Mark arrived**. |
| 2:15–2:40 | Terminal: `npm run simulate-call -- hindi` → **Incoming calls** | The caller says "haan", but the call only shows *Needs review*. The dispatcher picks the candidate, clicks **Confirm**, then **Open** and **Assign**. "The caller can't confirm; only the dispatcher can." |
| 2:40–3:00 | Real vs. simulated slide | "The AI suggests, the dispatcher confirms, and the crew gets it instantly. Phone calls and ambulances are simulated and it isn't connected to 112. Next step: a shadow-mode pilot on one highway corridor." |

Do **not** say or show any of these in the video: that a *real* ambulance has been dispatched (the units are simulated), that the app is connected to 112, or that the match score is an accuracy percentage.

Recording tips: use Chrome on `http://localhost:3000` (the mic needs localhost or HTTPS) in a quiet room. Rehearse twice. Keep the final cut under 3:00.
