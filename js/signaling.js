// Wraps the Socket.IO client (loaded globally via script tag as `io`)
// with a small typed-ish API the rest of the app can call without knowing
// about socket event names directly.

export function waitForIO(timeout = 5000) {
  return new Promise((resolve, reject) => {
    let elapsed = 0;
    const interval = setInterval(() => {
      // eslint-disable-next-line no-undef
      if (typeof io !== 'undefined') {
        clearInterval(interval);
        resolve();
      } else if (elapsed >= timeout) {
        clearInterval(interval);
        reject(new Error('Socket.IO failed to load'));
      }
      elapsed += 100;
    }, 100);
  });
}

export class Signaling {
  constructor() {
    // eslint-disable-next-line no-undef
    if (typeof io === 'undefined') {
      throw new Error('Socket.IO library not loaded. Make sure /socket.io/socket.io.js is accessible.');
    }
    // eslint-disable-next-line no-undef
    this.socket = io({ transports: ['websocket', 'polling'] });
    this._handlers = {};
    ['participant-joined', 'participant-left', 'participant-ready', 'participant-media',
     'participant-removed', 'you-were-removed', 'host-changed', 'filter-changed',
     'layout-changed', 'timer-changed', 'countdown-start', 'shot-advanced', 'shots-reset',
     'peer-frame', 'room-lock-changed', 'session-ended', 'signal', 'all-ready', 'connect', 'disconnect'
    ].forEach(evt => {
      this.socket.on(evt, (payload) => this._emit(evt, payload));
    });
  }

  on(evt, fn) {
    (this._handlers[evt] ||= []).push(fn);
    return () => { this._handlers[evt] = this._handlers[evt].filter(f => f !== fn); };
  }

  _emit(evt, payload) {
    (this._handlers[evt] || []).forEach(fn => fn(payload));
  }

  get id() { return this.socket.id; }

  createRoom(name) {
    return new Promise(resolve => this.socket.emit('create-room', { name }, resolve));
  }
  joinRoom(roomId, name) {
    return new Promise(resolve => this.socket.emit('join-room', { roomId, name }, resolve));
  }
  sendSignal(to, data) { this.socket.emit('signal', { to, data }); }
  setReady(ready) { this.socket.emit('ready-state', { ready }); }
  setFilter(filterIndex) { this.socket.emit('host-set-filter', { filterIndex }); }
  setLayout(layout) { this.socket.emit('host-set-layout', { layout }); }
  setTimer(timerSeconds) { this.socket.emit('host-set-timer', { timerSeconds }); }
  startCountdown() { this.socket.emit('host-start-countdown'); }
  advanceShot() { this.socket.emit('advance-shot'); }
  resetShots() { this.socket.emit('reset-shots'); }
  sendFrame(shotIndex, dataUrl) { this.socket.emit('capture-frame', { shotIndex, dataUrl }); }
  lockRoom(locked) { this.socket.emit('host-lock-room', { locked }); }
  removeParticipant(socketId) { this.socket.emit('host-remove-participant', { socketId }); }
  endSession() { this.socket.emit('host-end-session'); }
  setMediaState(camOn, micOn) { this.socket.emit('media-state', { camOn, micOn }); }
  leaveRoom() { this.socket.emit('leave-room'); }
}
