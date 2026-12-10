/**
 * Socket.IO push: replaces 2-second polling on the dispatcher console and driver app.
 *
 * Rooms
 *   dispatchers      dispatcher + admin sockets: every call, job and audit change
 *   unit:<UNIT-ID>   one ambulance: only its own job changes
 *
 * Events are small change signals plus the changed object; screens refetch through the
 * normal REST API, so the REST layer stays the single source of truth and the auth rules.
 * When AUTH_ENABLED=true a socket needs a valid token (dispatcher/admin, or a driver bound
 * to one unit). Without auth, a socket names the room it wants in the handshake.
 */
import { Server } from 'socket.io';
import { authEnabled, verifyToken } from './auth.js';
import { bus } from './events.js';
import { callerView, verifyCaller } from './caller.js';
import { getCall } from './telephony.js';
import { validMicCode } from './phoneMic.js';

let io = null;

/** Strips caller details from a call before it leaves the server on a socket. */
function callSignal(c) {
  return { id: c.id, status: c.status, urgent: Boolean(c.urgent), updatedAt: c.updatedAt };
}

export function attachRealtime(httpServer, { unitIds = [] } = {}) {
  io = new Server(httpServer, { path: '/socket.io', serveClient: false, cors: { origin: false } });

  io.use((socket, next) => {
    const { token, role, unitId, callId, callerToken } = socket.handshake.auth || {};
    if (role === 'mic') {
      // Phone mic: may only receive Thikana's prompts for its pairing code.
      const code = String(socket.handshake.auth?.code || '').toUpperCase();
      if (!validMicCode(code)) return next(new Error('unknown phone code'));
      socket.data.user = { role: 'mic', code };
      return next();
    }
    if (role === 'caller') {
      // Web caller: may only follow their own call, proven by the caller token.
      if (!verifyCaller(callId, callerToken)) return next(new Error('unknown call'));
      socket.data.user = { role: 'caller', callId };
      return next();
    }
    if (authEnabled()) {
      const user = verifyToken(token);
      if (!user) return next(new Error('login required'));
      socket.data.user = user;
    } else {
      // No-auth mode (tests / local demo): trust the requested room.
      socket.data.user = role === 'driver' ? { role: 'driver', unitId } : { role: 'dispatcher' };
    }
    return next();
  });

  io.on('connection', (socket) => {
    const user = socket.data.user;
    if (user.role === 'mic') {
      socket.join(`mic:${user.code}`);
      io.to('dispatchers').emit('mic:phone', { code: user.code, connected: true });
      socket.on('disconnect', () => io.to('dispatchers').emit('mic:phone', { code: user.code, connected: false }));
    } else if (user.role === 'caller') {
      socket.join(`caller:${user.callId}`);
    } else if (user.role === 'driver') {
      if (unitIds.includes(user.unitId)) socket.join(`unit:${user.unitId}`);
    } else {
      socket.join('dispatchers');
    }
    socket.emit('ready', { role: user.role, unitId: user.unitId || null });
  });

  const onCall = (c) => {
    io.to('dispatchers').emit('call:update', callSignal(c));
    if (c.channel === 'web') io.to(`caller:${c.id}`).emit('caller:update', callerView(c));
  };
  const onJob = (j) => {
    io.to('dispatchers').emit('job:update', j);
    io.to(`unit:${j.unitId}`).emit('job:update', j);
    const call = j.callId ? getCall(j.callId) : null;
    if (call?.channel === 'web') io.to(`caller:${call.id}`).emit('caller:update', callerView(call));
  };
  const onAudit = (e) => io.to('dispatchers').emit('audit', e);
  const onUnitLocation = (u) => {
    io.to('dispatchers').emit('unit:location', u);
    io.to(`unit:${u.unitId}`).emit('unit:location', u);
    const call = u.callId ? getCall(u.callId) : null;
    if (call?.channel === 'web') {
      // The caller sees only their own ambulance: position + ETA.
      io.to(`caller:${call.id}`).emit('caller:ambulance', {
        lat: u.position.lat, lon: u.position.lon, etaSeconds: u.etaSeconds, distanceMeters: u.distanceMeters,
      });
    }
  };
  const onHandoff = (h) => io.to('dispatchers').emit('handoff', h);
  const onReceived = (p) => io.to('dispatchers').emit('erss:packet', p);
  const onCorridorJob = (j) => io.to('dispatchers').emit('corridor:job', j);
  const onDemoReset = () => io.emit('demo:reset');
  bus.on('demoReset', onDemoReset);
  bus.on('corridorJob', onCorridorJob);
  bus.on('unitLocation', onUnitLocation);
  bus.on('handoff', onHandoff);
  bus.on('handoffReceived', onReceived);
  // Phone mic: text spoken on a paired phone, for the console that showed the code.
  const onPhoneMic = (m) => io.to('dispatchers').emit('mic:text', m);
  bus.on('phoneMic', onPhoneMic);
  const onPhoneMicSay = (m) => io.to(`mic:${m.code}`).emit('mic:say', m);
  bus.on('phoneMicSay', onPhoneMicSay);
  // Talk to control: every console sees both directions; the ambulance hears control's replies.
  const onRadio = (m) => {
    io.to('dispatchers').emit('radio', m);
    if (m.from === 'control') io.to(`unit:${m.unitId}`).emit('radio', m);
  };
  bus.on('radio', onRadio);
  bus.on('call', onCall);
  bus.on('job', onJob);
  bus.on('audit', onAudit);

  io.on('close', () => {
    bus.off('demoReset', onDemoReset);
    bus.off('call', onCall);
    bus.off('phoneMic', onPhoneMic);
    bus.off('phoneMicSay', onPhoneMicSay);
    bus.off('radio', onRadio);
    bus.off('job', onJob);
    bus.off('audit', onAudit);
    bus.off('unitLocation', onUnitLocation);
    bus.off('corridorJob', onCorridorJob);
    bus.off('handoff', onHandoff);
    bus.off('handoffReceived', onReceived);
  });
  return io;
}

export function realtimeStatus() {
  return { enabled: Boolean(io), clients: io ? io.engine.clientsCount : 0 };
}
