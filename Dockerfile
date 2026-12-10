# Stage 1: Build the Vite vanilla JS client
FROM node:22-alpine AS client-builder

WORKDIR /app/client
COPY client/package*.json ./
RUN npm install --no-audit --no-fund

COPY client/ ./
RUN npm run build

# Stage 2: Install server dependencies and run the Express server
FROM node:22-alpine AS runner

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000

COPY server/package*.json ./server/
RUN cd server && npm install --omit=dev --no-audit --no-fund

COPY server/ ./server/
# Shared voice-flow scripts used by both the browser and the phone bridge
COPY client/package.json ./client/package.json
COPY client/src/voice/ ./client/src/voice/
# OSM helpers reused by the on-demand corridor generator (server/corridorGenerator.js)
COPY scripts/fetch_osm.js ./scripts/fetch_osm.js
COPY package.json ./package.json
COPY data/ ./data/
# Labelled phrases people read out in /analytics (Real-audio evaluation)
COPY tests/eval/cases.json ./tests/eval/cases.json
COPY --from=client-builder /app/client/dist ./client/dist

EXPOSE 3000

CMD ["node", "server/index.js"]
