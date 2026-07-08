import { FILTERS, getFilter } from './filters.js';
import { HandTracker } from './hands.js';
import { audio } from './audio.js';
import { renderFilteredFrame } from './fx.js';
import { GridManager } from './grid.js';
import { Signaling, waitForIO } from './signaling.js';
import { PeerManager } from './webrtc.js';
import { buildCollage, renderStrip, downloadCanvas } from './strip.js';

const $ = sel => document.querySelector(sel);

/* ---------------- DOM ---------------- */
const lobby = $('#lobby');
const nameInput = $('#nameInput');
const createRoomBtn = $('#createRoomBtn');
const joinCodeInput = $('#joinCodeInput');
const joinRoomBtn = $('#joinRoomBtn');
const lobbyError = $('#lobbyError');

const roomView = $('#roomView');
const roomCodeText = $('#roomCodeText');
const copyLinkBtn = $('#copyLinkBtn');
const qrBtn = $('#qrBtn');
const participantCount = $('#participantCount');
const micToggle = $('#micToggle');
const camToggle = $('#camToggle');
const soundToggle = $('#soundToggle');
const leaveBtn = $('#leaveBtn');

const videoGrid = $('#videoGrid');
const roomIdleHint = $('#roomIdleHint');
const readySummary = $('#readySummary');
const countdownLayer = $('#countdownLayer');
const countdownNumber = $('#countdownNumber');
const shotProgress = $('#shotProgress');
const flashEl = $('#flash');

const hostPanel = $('#hostPanel');
const filterStripEl = $('#filterStrip');
const layoutChoicesEl = $('#layoutChoices');
const timerChoicesEl = $('#timerChoices');
const startCaptureBtn = $('#startCaptureBtn');
const lockRoomBtn = $('#lockRoomBtn');
const endSessionBtn = $('#endSessionBtn');
const participantAdmin = $('#participantAdmin');
const guestNote = $('#guestNote');

const printerDock = $('#printerDock');
const stripWrap = $('#stripWrap');
const stripCanvas = $('#stripCanvas');

const resultActions = $('#resultActions');
const captionInput = $('#captionInput');
const downloadBtn = $('#downloadBtn');
const downloadHiResBtn = $('#downloadHiResBtn');
const printBtn = $('#printBtn');
const shareBtn = $('#shareBtn');
const anotherBtn = $('#anotherBtn');

const qrModal = $('#qrModal');
const qrCanvasWrap = $('#qrCanvasWrap');
const qrLinkText = $('#qrLinkText');
const qrCloseBtn = $('#qrCloseBtn');

const toastEl = $('#toast');
const captureBuffer = $('#captureBuffer');

/* ---------------- State ---------------- */
const state = {
  phase: 'lobby',
  roomId: null,
  myId: null,
  isHost: false,
  locked: false,
  filterIndex: 0,
  layout: 4,
  timerSeconds: 7,
  shotIndex: 0,
  shotCollages: [],
  currentShotFrames: new Map(),
  expectedIds: [],
  soundOn: true,
  localStream: null,
};

const participants = new Map(); // socketId -> {name, ready, camOn, micOn}
let signaling = null;
let peers = null;
let grid = null;
let localTracker = null;
let toastTimer = null;
const speakingDetectors = new Map();

/* ---------------- URL prefill ---------------- */
const urlRoom = new URLSearchParams(location.search).get('room');
if (urlRoom) joinCodeInput.value = urlRoom.toUpperCase();

/* ================================================================ */
/* LOBBY                                                             */
/* ================================================================ */
createRoomBtn.addEventListener('click', () => enterRoom('create'));
joinRoomBtn.addEventListener('click', () => enterRoom('join'));

function extractRoomCode(raw) {
  const trimmed = raw.trim();
  try {
    const url = new URL(trimmed);
    const fromQuery = url.searchParams.get('room');
    if (fromQuery) return fromQuery.toUpperCase();
  } catch (_) { /* not a URL, fall through */ }
  return trimmed.toUpperCase();
}

async function enterRoom(mode) {
  try {
    lobbyError.setAttribute('aria-hidden', 'true');
    const name = nameInput.value.trim() || `Guest ${Math.floor(Math.random() * 900 + 100)}`;

    let stream;
    const isDemoMode = new URLSearchParams(location.search).has('demo');
    
    if (!isDemoMode) {
      try {
        // Add timeout to camera request (10 seconds)
        const timeoutPromise = new Promise((_, reject) => 
          setTimeout(() => reject(new Error('Camera permission timeout')), 10000)
        );
        const mediaPromise = navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 960 }, height: { ideal: 720 }, facingMode: 'user' },
          audio: true,
        });
        stream = await Promise.race([mediaPromise, timeoutPromise]);
      } catch (e) {
        console.error('Media error:', e);
        showLobbyError('Camera & mic access is required to join the booth. Please check your device. (Or use ?demo for testing)');
        return;
      }
    } else {
      // Demo mode: create a blank canvas stream
      const canvas = document.createElement('canvas');
      canvas.width = 960;
      canvas.height = 720;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#1a1a1a';
      ctx.fillRect(0, 0, 960, 720);
      ctx.fillStyle = '#fff';
      ctx.font = '20px Arial';
      ctx.textAlign = 'center';
      ctx.fillText('📷 Demo Mode (No Camera)', 480, 360);
      
      const videoStream = canvas.captureStream(30);
      stream = videoStream;
    }
    
    state.localStream = stream;

    // Wait for Socket.IO to load
    try {
      await waitForIO();
    } catch (e) {
      console.error('Socket.IO load error:', e);
      showLobbyError('Could not connect to server. Make sure the server is running.');
      return;
    }

    signaling = new Signaling();
    bindSignalingEvents();

    // Wait for socket to connect
    await new Promise((resolve, reject) => {
      if (signaling.socket.connected) {
        resolve();
      } else {
        signaling.socket.once('connect', resolve);
        setTimeout(() => reject(new Error('Socket connection timeout')), 5000);
      }
    });

    let res;
    if (mode === 'create') {
      res = await signaling.createRoom(name);
    } else {
      const code = extractRoomCode(joinCodeInput.value);
      if (!code) { showLobbyError('Enter a room code or paste an invite link.'); return; }
      res = await signaling.joinRoom(code, name);
    }

    if (!res.ok) { 
      showLobbyError(res.error || 'Could not join that room.'); 
      console.error('Room creation error:', res);
      return; 
    }

    state.roomId = res.room.id;
    state.myId = signaling.id;
    state.isHost = res.room.hostId === state.myId;
    state.filterIndex = res.room.filterIndex;
    state.layout = res.room.layout;
    state.timerSeconds = res.room.timerSeconds;
    state.shotIndex = res.room.shotIndex;

    res.room.participants.forEach(p => participants.set(p.socketId, { name: p.name, ready: p.ready, camOn: p.camOn, micOn: p.micOn }));

    setupRoomUI();

    peers = new PeerManager(state.localStream, signaling, {
      onTrack: (socketId, remoteStream) => {
        const name = participants.get(socketId)?.name || 'Guest';
        grid.addRemoteTile(socketId, name, remoteStream);
        attachSpeakingDetector(socketId, remoteStream);
      },
      onState: (socketId, connState) => grid.setConnectionState(socketId, connState),
      onClose: (socketId) => grid.removeTile(socketId),
    });

    if (mode === 'join' && res.existingPeerIds) {
      res.existingPeerIds.forEach(id => peers.offerTo(id));
    }

    console.log('Hiding lobby, showing room view');
    lobby.setAttribute('aria-hidden', 'true');
    roomView.setAttribute('aria-hidden', 'false');
    state.phase = 'room-idle';

    audio.startAmbience();
    startLocalHandTracking();
    console.log('Room setup complete');
  } catch (err) {
    console.error('Fatal error in enterRoom:', err);
    showLobbyError('An error occurred: ' + err.message);
  }
}

function showLobbyError(msg) {
  lobbyError.textContent = msg;
  lobbyError.setAttribute('aria-hidden', 'false');
}

/* ================================================================ */
/* ROOM UI SETUP                                                     */
/* ================================================================ */
function setupRoomUI() {
  roomCodeText.textContent = state.roomId;
  grid = new GridManager(videoGrid);
  grid.addLocalTile(state.myId, participants.get(state.myId)?.name || 'You', state.localStream);
  attachSpeakingDetector(state.myId, state.localStream, true);
  grid.applyFilter(getFilter(FILTERS[state.filterIndex].id));

  buildFilterStrip();
  selectFilterUI(state.filterIndex);
  [...layoutChoicesEl.children].forEach(c => c.classList.toggle('active', parseInt(c.dataset.layout, 10) === state.layout));
  [...timerChoicesEl.children].forEach(c => c.classList.toggle('active', parseInt(c.dataset.timer, 10) === state.timerSeconds));

  hostPanel.setAttribute('aria-hidden', String(!state.isHost));
  guestNote.setAttribute('aria-hidden', String(state.isHost));

  refreshParticipantCount();
  refreshReadySummary();
  if (state.isHost) renderParticipantAdmin();
}

function refreshParticipantCount() {
  participantCount.textContent = `${participants.size} / 8`;
}

function refreshReadySummary() {
  const readyCount = [...participants.values()].filter(p => p.ready).length;
  readySummary.textContent = `${readyCount} of ${participants.size} ready`;
  const allReady = participants.size > 0 && readyCount === participants.size;
  if (state.isHost) startCaptureBtn.disabled = !allReady || state.phase !== 'room-idle';
  startCaptureBtn.textContent = allReady
    ? `Start Session · ${state.layout} photos`
    : 'Waiting for everyone to be ready…';
}

function renderParticipantAdmin() {
  participantAdmin.innerHTML = '';
  participants.forEach((p, socketId) => {
    const row = document.createElement('div');
    row.className = 'participant-row';
    const isMe = socketId === state.myId;
    row.innerHTML = `<span>${escapeHtml(p.name)}${isMe ? ' (you)' : ''}${state.isHost && socketId === state.myId ? ' · host' : ''}</span>`;
    if (!isMe) {
      const btn = document.createElement('button');
      btn.textContent = 'Remove';
      btn.addEventListener('click', () => signaling.removeParticipant(socketId));
      row.appendChild(btn);
    }
    participantAdmin.appendChild(row);
  });
}

function escapeHtml(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

/* ================================================================ */
/* FILTER / LAYOUT / TIMER PANEL (host-driven, synced to everyone)   */
/* ================================================================ */
function buildFilterStrip() {
  filterStripEl.innerHTML = '';
  FILTERS.forEach((f, i) => {
    const btn = document.createElement('button');
    btn.className = 'filter-thumb';
    btn.innerHTML = `<span class="swatch" style="filter:${f.css}"></span><span class="fname">${f.name}</span>`;
    if (state.isHost) btn.addEventListener('click', () => signaling.setFilter(i));
    else btn.disabled = true;
    filterStripEl.appendChild(btn);
  });
}
function selectFilterUI(i) {
  [...filterStripEl.children].forEach((el, idx) => el.classList.toggle('active', idx === i));
}

layoutChoicesEl.addEventListener('click', e => {
  if (!state.isHost) return;
  const btn = e.target.closest('.chip'); if (!btn) return;
  signaling.setLayout(parseInt(btn.dataset.layout, 10));
});
timerChoicesEl.addEventListener('click', e => {
  if (!state.isHost) return;
  const btn = e.target.closest('.chip'); if (!btn) return;
  signaling.setTimer(parseInt(btn.dataset.timer, 10));
});
startCaptureBtn.addEventListener('click', () => {
  if (!state.isHost || startCaptureBtn.disabled) return;
  beginSequence();
});
lockRoomBtn.addEventListener('click', () => {
  if (!state.isHost) return;
  state.locked = !state.locked;
  signaling.lockRoom(state.locked);
});
endSessionBtn.addEventListener('click', () => {
  if (!state.isHost) return;
  if (confirm('End the session for everyone?')) signaling.endSession();
});

/* ================================================================ */
/* HAND TRACKING → ready state / gestures                            */
/* ================================================================ */
async function startLocalHandTracking() {
  const localVideoEl = grid.getVideoEl(state.myId);
  localTracker = new HandTracker(localVideoEl, onHandUpdate);
  try {
    await localTracker.init();
    localTracker.start();
  } catch (e) {
    console.warn('Hand tracking unavailable', e);
  }
}

let lastReadySent = null;
function onHandUpdate(res) {
  if (state.phase === 'room-idle' || state.phase === 'awaiting-next-shot') {
    if (res.readySticky !== lastReadySent) {
      lastReadySent = res.readySticky;
      signaling.setReady(res.readySticky);
    }
  }
  if (state.isHost && state.phase === 'room-idle' && res.thumbsUpStable && !startCaptureBtn.disabled) {
    beginSequence();
  }
  if (state.isHost && state.phase === 'room-idle' && res.swipe) {
    signaling.setFilter((state.filterIndex + (res.swipe === 'left' ? 1 : -1) + FILTERS.length) % FILTERS.length);
  }
}

/* ================================================================ */
/* SIGNALING EVENTS                                                   */
/* ================================================================ */
function bindSignalingEvents() {
  signaling.on('participant-joined', (p) => {
    participants.set(p.socketId, { name: p.name, ready: p.ready, camOn: p.camOn, micOn: p.micOn });
    grid.ensurePlaceholder(p.socketId, p.name);
    refreshParticipantCount(); refreshReadySummary();
    if (state.isHost) renderParticipantAdmin();
    showToast(`${p.name} joined`);
  });

  signaling.on('participant-left', ({ socketId }) => {
    const name = participants.get(socketId)?.name || 'Someone';
    participants.delete(socketId);
    grid.removeTile(socketId);
    peers.closePeer(socketId);
    speakingDetectors.delete(socketId);
    refreshParticipantCount(); refreshReadySummary();
    if (state.isHost) renderParticipantAdmin();
    showToast(`${name} left`);
  });

  signaling.on('participant-removed', ({ socketId }) => {
    participants.delete(socketId);
    grid.removeTile(socketId);
    peers.closePeer(socketId);
    refreshParticipantCount(); refreshReadySummary();
    if (state.isHost) renderParticipantAdmin();
  });

  signaling.on('you-were-removed', () => {
    alert('The host removed you from the room.');
    location.href = location.pathname;
  });

  signaling.on('host-changed', ({ hostId }) => {
    state.isHost = hostId === state.myId;
    hostPanel.setAttribute('aria-hidden', String(!state.isHost));
    guestNote.setAttribute('aria-hidden', String(state.isHost));
    buildFilterStrip(); selectFilterUI(state.filterIndex);
    if (state.isHost) { renderParticipantAdmin(); showToast('You are now the host'); }
  });

  signaling.on('participant-ready', ({ socketId, ready }) => {
    if (participants.has(socketId)) participants.get(socketId).ready = ready;
    grid.setReady(socketId, ready);
    refreshReadySummary();
  });

  signaling.on('participant-media', ({ socketId, camOn, micOn }) => {
    if (participants.has(socketId)) Object.assign(participants.get(socketId), { camOn, micOn });
  });

  signaling.on('filter-changed', ({ filterIndex }) => {
    state.filterIndex = filterIndex;
    grid.applyFilter(getFilter(FILTERS[filterIndex].id));
    selectFilterUI(filterIndex);
  });

  signaling.on('layout-changed', ({ layout }) => {
    state.layout = layout;
    [...layoutChoicesEl.children].forEach(c => c.classList.toggle('active', parseInt(c.dataset.layout, 10) === layout));
    refreshReadySummary();
  });

  signaling.on('timer-changed', ({ timerSeconds }) => {
    state.timerSeconds = timerSeconds;
    [...timerChoicesEl.children].forEach(c => c.classList.toggle('active', parseInt(c.dataset.timer, 10) === timerSeconds));
  });

  signaling.on('countdown-start', ({ target, seconds, shotIndex }) => runCountdown(target, seconds, shotIndex));
  signaling.on('shot-advanced', ({ shotIndex }) => { state.shotIndex = shotIndex; });
  signaling.on('shots-reset', () => { state.shotIndex = 0; state.shotCollages = []; });

  signaling.on('peer-frame', ({ socketId, shotIndex, dataUrl }) => {
    if (shotIndex !== state.shotIndex) return;
    state.currentShotFrames.set(socketId, dataUrl);
  });

  signaling.on('room-lock-changed', ({ locked }) => {
    state.locked = locked;
    showToast(locked ? 'Room locked' : 'Room unlocked');
  });

  signaling.on('session-ended', () => {
    showToast('The host ended the session');
    setTimeout(() => { location.href = location.pathname; }, 1800);
  });

  signaling.on('disconnect', () => showToast('Reconnecting…'));
}

/* ================================================================ */
/* CAPTURE SEQUENCE                                                   */
/* ================================================================ */
function beginSequence() {
  state.shotCollages = [];
  signaling.resetShots();
  setTimeout(() => signaling.startCountdown(), 60);
}

function runCountdown(target, seconds, shotIndex) {
  state.phase = 'countdown';
  state.shotIndex = shotIndex;
  state.currentShotFrames = new Map();
  state.expectedIds = [...participants.keys()].sort();

  roomIdleHint.setAttribute('aria-hidden', 'true');
  countdownLayer.setAttribute('aria-hidden', 'false');
  shotProgress.textContent = `Shot ${shotIndex + 1} of ${state.layout}`;
  audio.filmRewind(Math.min(0.9, seconds * 0.15));

  let lastShown = null;
  function tick() {
    const remaining = Math.max(0, target - Date.now());
    const secondsLeft = Math.ceil(remaining / 1000);
    if (secondsLeft !== lastShown && secondsLeft > 0) {
      lastShown = secondsLeft;
      countdownNumber.textContent = secondsLeft;
      restartCountAnim();
      audio.beep(secondsLeft <= 2 ? 990 : 660);
    }
    if (remaining <= 0) {
      capturePhoto(shotIndex);
      return;
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}

function restartCountAnim() {
  countdownNumber.style.animation = 'none';
  void countdownNumber.offsetWidth;
  countdownNumber.style.animation = '';
}

async function capturePhoto(shotIndex) {
  audio.shutter();
  flashEl.classList.remove('flash-fire'); void flashEl.offsetWidth; flashEl.classList.add('flash-fire');
  countdownLayer.setAttribute('aria-hidden', 'true');

  const localVideoEl = grid.getVideoEl(state.myId);
  captureBuffer.width = 640; captureBuffer.height = 480;
  const ctx = captureBuffer.getContext('2d');
  renderFilteredFrame(ctx, localVideoEl, 640, 480, getFilter(FILTERS[state.filterIndex].id));
  const dataUrl = captureBuffer.toDataURL('image/jpeg', 0.85);

  state.currentShotFrames.set(state.myId, dataUrl);
  signaling.sendFrame(shotIndex, dataUrl);

  state.phase = 'awaiting-frames';
  await waitForShotFrames();
  await finishShot(shotIndex);
}

function waitForShotFrames() {
  return new Promise(resolve => {
    const start = Date.now();
    const check = () => {
      const have = state.expectedIds.filter(id => state.currentShotFrames.has(id)).length;
      if (have >= state.expectedIds.length || Date.now() - start > 3000) return resolve();
      setTimeout(check, 120);
    };
    check();
  });
}

async function finishShot(shotIndex) {
  const frames = state.expectedIds.map(id => ({
    dataUrl: state.currentShotFrames.get(id) || null,
    name: participants.get(id)?.name || 'Guest',
  }));
  const collage = await buildCollage(frames);
  state.shotCollages[shotIndex] = collage;

  const isLast = shotIndex + 1 >= state.layout;
  if (isLast) {
    developStrip();
  } else {
    state.phase = 'awaiting-next-shot';
    if (state.isHost) {
      setTimeout(() => {
        signaling.advanceShot();
        setTimeout(() => signaling.startCountdown(), 250);
      }, 900);
    }
  }
}

/* ================================================================ */
/* DEVELOP + PRINT                                                    */
/* ================================================================ */
async function developStrip() {
  state.phase = 'developing';
  audio.filmRoll(1.0);
  await renderStrip(stripCanvas, state.shotCollages, { caption: captionInput.value.trim(), roomName: state.roomId, scale: 1.3 });

  printerDock.setAttribute('aria-hidden', 'false');
  stripWrap.classList.remove('eject');
  void stripWrap.offsetWidth;
  audio.printerHum(1.5);

  setTimeout(() => { stripWrap.classList.add('eject'); audio.polaroidEject(); }, 350);
  setTimeout(() => {
    state.phase = 'result';
    resultActions.setAttribute('aria-hidden', 'false');
    hostPanel.setAttribute('aria-hidden', 'true');
    guestNote.setAttribute('aria-hidden', 'true');
  }, 2100);
}

downloadBtn.addEventListener('click', () => downloadCanvas(stripCanvas, `lumiere-together-${state.roomId}-${Date.now()}.png`));
downloadHiResBtn.addEventListener('click', async () => {
  const hi = document.createElement('canvas');
  await renderStrip(hi, state.shotCollages, { caption: captionInput.value.trim(), roomName: state.roomId, scale: 3 });
  downloadCanvas(hi, `lumiere-together-hd-${state.roomId}-${Date.now()}.png`);
});
printBtn.addEventListener('click', () => window.print());
shareBtn.addEventListener('click', async () => {
  try {
    const blob = await new Promise(res => stripCanvas.toBlob(res, 'image/png'));
    const file = new File([blob], 'lumiere-strip.png', { type: 'image/png' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: 'Our Lumière Booth strip' });
    } else {
      downloadCanvas(stripCanvas, `lumiere-together-${state.roomId}.png`);
    }
  } catch (e) { /* cancelled */ }
});
anotherBtn.addEventListener('click', () => {
  printerDock.setAttribute('aria-hidden', 'true');
  stripWrap.classList.remove('eject');
  captionInput.value = '';
  resultActions.setAttribute('aria-hidden', 'true');
  roomIdleHint.setAttribute('aria-hidden', 'false');
  state.phase = 'room-idle';
  hostPanel.setAttribute('aria-hidden', String(!state.isHost));
  guestNote.setAttribute('aria-hidden', String(state.isHost));
  if (state.isHost) signaling.resetShots();
});

/* ================================================================ */
/* HEADER CONTROLS                                                    */
/* ================================================================ */
copyLinkBtn.addEventListener('click', async () => {
  const link = `${location.origin}${location.pathname}?room=${state.roomId}`;
  try { await navigator.clipboard.writeText(link); showToast('Invite link copied'); }
  catch (e) { showToast(link); }
});

qrBtn.addEventListener('click', () => {
  const link = `${location.origin}${location.pathname}?room=${state.roomId}`;
  qrCanvasWrap.innerHTML = '';
  const c = document.createElement('canvas');
  qrCanvasWrap.appendChild(c);
  // eslint-disable-next-line no-undef
  QRCode.toCanvas(c, link, { width: 220, margin: 1, color: { dark: '#2B1D14', light: '#F1E4C8' } });
  qrLinkText.textContent = link;
  qrModal.setAttribute('aria-hidden', 'false');
});
qrCloseBtn.addEventListener('click', () => qrModal.setAttribute('aria-hidden', 'true'));

let micOn = true, camOn = true;
micToggle.addEventListener('click', () => {
  micOn = !micOn;
  peers.setLocalMuted(camOn, micOn);
  signaling.setMediaState(camOn, micOn);
  micToggle.textContent = micOn ? '🎤' : '🔇';
});
camToggle.addEventListener('click', () => {
  camOn = !camOn;
  peers.setLocalMuted(camOn, micOn);
  signaling.setMediaState(camOn, micOn);
  camToggle.textContent = camOn ? '📷' : '🚫';
});
soundToggle.addEventListener('click', () => {
  state.soundOn = !state.soundOn;
  audio.setEnabled(state.soundOn);
  soundToggle.textContent = state.soundOn ? '🔊' : '🔇';
});
leaveBtn.addEventListener('click', () => {
  signaling?.leaveRoom();
  location.href = location.pathname;
});

/* ================================================================ */
/* SPEAKING INDICATOR (lightweight volume-based)                      */
/* ================================================================ */
function attachSpeakingDetector(socketId, stream, isLocal = false) {
  if (!stream.getAudioTracks().length) return;
  const AC = window.AudioContext || window.webkitAudioContext;
  const ctx = new AC();
  const source = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 256;
  source.connect(analyser);
  const data = new Uint8Array(analyser.frequencyBinCount);
  speakingDetectors.set(socketId, { ctx, analyser, data, speaking: false });
  pollSpeaking();
}

let speakingPollScheduled = false;
function pollSpeaking() {
  if (speakingPollScheduled) return;
  speakingPollScheduled = true;
  const loop = () => {
    speakingDetectors.forEach((entry, socketId) => {
      entry.analyser.getByteFrequencyData(entry.data);
      const avg = entry.data.reduce((a, b) => a + b, 0) / entry.data.length;
      const speaking = avg > 18;
      if (speaking !== entry.speaking) {
        entry.speaking = speaking;
        grid?.setSpeaking(socketId, speaking);
      }
    });
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

/* ================================================================ */
/* TOAST                                                              */
/* ================================================================ */
function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.setAttribute('aria-hidden', 'false');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.setAttribute('aria-hidden', 'true'), 2600);
}
