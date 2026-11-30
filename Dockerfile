# Stage 1: Build the Vite vanilla JS client
FROM node:20-alpine AS client-builder

WORKDIR /app/client
COPY client/package*.json ./
RUN npm install --no-audit --no-fund

COPY client/ ./
RUN npm run build

# Stage 2: Install server dependencies and run the Express server
FROM node:20-alpine AS runner

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000

COPY server/package*.json ./server/
RUN cd server && npm install --omit=dev --no-audit --no-fund

COPY server/ ./server/
# Shared voice-flow scripts used by both the browser and the phone bridge
COPY client/package.json ./client/package.json
COPY client/src/voice/ ./client/src/voice/
COPY data/ ./data/
COPY --from=client-builder /app/client/dist ./client/dist

EXPOSE 3000

CMD ["node", "server/index.js"]
