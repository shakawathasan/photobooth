// Lumière Booth — signaling server
// Responsibilities: room lifecycle, WebRTC offer/answer/ICE relay, and
// broadcasting synchronized room state (filter, countdown, host controls).
// No video/audio ever touches this server — it only relays small JSON
// messages and, at capture time, small compressed still-frame images.

const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');
const { randomUUID } = require('crypto');

const PORT = process.env.PORT || 3000;
const MAX_PARTICIPANTS = 8;
const ROOM_CODE_LEN = 5;

const app = express();
app.use(express.static(path.join(__dirname, '..')));

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

/** @type {Map<string, Room>} */
const rooms = new Map();

function makeRoomCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no ambiguous chars
  let code;
  do {
    code = Array.from({ length: ROOM_CODE_LEN }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function createRoom(hostSocketId, hostName) {
  const id = makeRoomCode();
  const room = {
    id,
    hostId: hostSocketId,
    locked: false,
    filterIndex: 0,
    layout: 4,
    timerSeconds: 7,
    countdownTarget: null,
    shotIndex: 0,
    participants: new Map(), // socketId -> { name, ready, camOn, micOn }
  };
  room.participants.set(hostSocketId, { name: hostName || 'Host', ready: false, camOn: true, micOn: true });
  rooms.set(id, room);
  return room;
}

function roomSummary(room) {
  return {
    id: room.id,
    hostId: room.hostId,
    locked: room.locked,
    filterIndex: room.filterIndex,
    layout: room.layout,
    timerSeconds: room.timerSeconds,
    shotIndex: room.shotIndex,
    participants: [...room.participants.entries()].map(([socketId, p]) => ({ socketId, ...p })),
  };
}

function everyoneReady(room) {
  if (room.participants.size < 1) return false;
  return [...room.participants.values()].every(p => p.ready);
}

io.on('connection', (socket) => {
  let currentRoomId = null;

  socket.on('create-room', ({ name } = {}, cb) => {
    const room = createRoom(socket.id, name);
    socket.join(room.id);
    currentRoomId = room.id;
    cb?.({ ok: true, room: roomSummary(room) });
  });

  socket.on('join-room', ({ roomId, name } = {}, cb) => {
    const room = rooms.get((roomId || '').toUpperCase());
    if (!room) return cb?.({ ok: false, error: 'Room not found.' });
    if (room.locked) return cb?.({ ok: false, error: 'This room is locked by the host.' });
    if (room.participants.size >= MAX_PARTICIPANTS) return cb?.({ ok: false, error: 'Room is full (8 max).' });

    const existingPeerIds = [...room.participants.keys()];
    room.participants.set(socket.id, { name: name || `Guest ${room.participants.size + 1}`, ready: false, camOn: true, micOn: true });
    socket.join(room.id);
    currentRoomId = room.id;

    cb?.({ ok: true, room: roomSummary(room), existingPeerIds });
    socket.to(room.id).emit('participant-joined', { socketId: socket.id, ...room.participants.get(socket.id) });
  });

  // ---- WebRTC signaling relay (offer / answer / ICE candidates) ----
  socket.on('signal', ({ to, data }) => {
    if (!to) return;
    io.to(to).emit('signal', { from: socket.id, data });
  });

  // ---- Ready state (both-hands-raised gesture) ----
  socket.on('ready-state', ({ ready }) => {
    const room = rooms.get(currentRoomId);
    if (!room || !room.participants.has(socket.id)) return;
    room.participants.get(socket.id).ready = !!ready;
    io.to(room.id).emit('participant-ready', { socketId: socket.id, ready: !!ready });
    if (everyoneReady(room)) io.to(room.id).emit('all-ready');
  });

  // ---- Host controls ----
  socket.on('host-set-filter', ({ filterIndex }) => {
    const room = rooms.get(currentRoomId);
    if (!room || room.hostId !== socket.id) return;
    room.filterIndex = filterIndex;
    io.to(room.id).emit('filter-changed', { filterIndex });
  });

  socket.on('host-set-layout', ({ layout }) => {
    const room = rooms.get(currentRoomId);
    if (!room || room.hostId !== socket.id) return;
    room.layout = layout;
    io.to(room.id).emit('layout-changed', { layout });
  });

  socket.on('host-set-timer', ({ timerSeconds }) => {
    const room = rooms.get(currentRoomId);
    if (!room || room.hostId !== socket.id) return;
    room.timerSeconds = timerSeconds;
    io.to(room.id).emit('timer-changed', { timerSeconds });
  });

  socket.on('host-start-countdown', () => {
    const room = rooms.get(currentRoomId);
    if (!room || room.hostId !== socket.id) return;
    const target = Date.now() + 900; // small buffer so every client's timer starts in sync
    room.countdownTarget = target;
    io.to(room.id).emit('countdown-start', { target, seconds: room.timerSeconds, shotIndex: room.shotIndex });
  });

  socket.on('advance-shot', () => {
    const room = rooms.get(currentRoomId);
    if (!room || room.hostId !== socket.id) return;
    room.shotIndex += 1;
    io.to(room.id).emit('shot-advanced', { shotIndex: room.shotIndex });
  });

  socket.on('reset-shots', () => {
    const room = rooms.get(currentRoomId);
    if (!room || room.hostId !== socket.id) return;
    room.shotIndex = 0;
    io.to(room.id).emit('shots-reset');
  });

  // ---- Frame relay at capture time (small compressed JPEG dataURLs) ----
  socket.on('capture-frame', ({ shotIndex, dataUrl }) => {
    const room = rooms.get(currentRoomId);
    if (!room) return;
    socket.to(room.id).emit('peer-frame', { socketId: socket.id, shotIndex, dataUrl });
  });

  socket.on('host-lock-room', ({ locked }) => {
    const room = rooms.get(currentRoomId);
    if (!room || room.hostId !== socket.id) return;
    room.locked = !!locked;
    io.to(room.id).emit('room-lock-changed', { locked: room.locked });
  });

  socket.on('host-remove-participant', ({ socketId }) => {
    const room = rooms.get(currentRoomId);
    if (!room || room.hostId !== socket.id) return;
    room.participants.delete(socketId);
    io.to(room.id).emit('participant-removed', { socketId });
    io.sockets.sockets.get(socketId)?.leave(room.id);
    io.to(socketId).emit('you-were-removed');
  });

  socket.on('host-end-session', () => {
    const room = rooms.get(currentRoomId);
    if (!room || room.hostId !== socket.id) return;
    io.to(room.id).emit('session-ended');
    rooms.delete(room.id);
  });

  socket.on('media-state', ({ camOn, micOn }) => {
    const room = rooms.get(currentRoomId);
    if (!room || !room.participants.has(socket.id)) return;
    const p = room.participants.get(socket.id);
    if (camOn !== undefined) p.camOn = camOn;
    if (micOn !== undefined) p.micOn = micOn;
    io.to(room.id).emit('participant-media', { socketId: socket.id, camOn: p.camOn, micOn: p.micOn });
  });

  socket.on('leave-room', () => handleLeave());
  socket.on('disconnect', () => handleLeave());

  function handleLeave() {
    const room = rooms.get(currentRoomId);
    if (!room) return;
    room.participants.delete(socket.id);
    socket.to(room.id).emit('participant-left', { socketId: socket.id });

    if (room.participants.size === 0) {
      rooms.delete(room.id);
    } else if (room.hostId === socket.id) {
      // promote the longest-tenured remaining participant to host
      const nextHostId = room.participants.keys().next().value;
      room.hostId = nextHostId;
      io.to(room.id).emit('host-changed', { hostId: nextHostId });
    }
    currentRoomId = null;
  }
});

server.listen(PORT, () => {
  console.log(`Lumière Booth signaling server listening on http://localhost:${PORT}`);
});
