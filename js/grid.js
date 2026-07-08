import { cssFilterString } from './fx.js';
import { FILTERS } from './filters.js';

export class GridManager {
  constructor(containerEl) {
    this.container = containerEl;
    this.tiles = new Map(); // socketId -> { el, videoEl, readyDot, connDot }
    this.currentFilter = FILTERS[0];
  }

  _layoutClass(count) {
    if (count <= 1) return 'grid-1';
    if (count === 2) return 'grid-2';
    if (count === 3) return 'grid-3';
    if (count === 4) return 'grid-4';
    return 'grid-5plus';
  }

  _relayout() {
    const count = this.tiles.size;
    this.container.className = 'video-grid ' + this._layoutClass(count);
  }

  _makeTile(socketId, name, isLocal) {
    const el = document.createElement('div');
    el.className = 'video-tile' + (isLocal ? ' is-local' : '');
    el.innerHTML = `
      <video autoplay playsinline ${isLocal ? 'muted' : ''}></video>
      <div class="tile-grain"></div>
      <div class="tile-badges">
        <span class="ready-dot" title="Ready"></span>
        <span class="conn-dot conn-connecting" title="Connection"></span>
      </div>
      <div class="tile-name">${escapeHtml(name)}${isLocal ? ' (you)' : ''}</div>
      <div class="speaking-ring"></div>
    `;
    this.container.appendChild(el);
    const videoEl = el.querySelector('video');
    videoEl.style.filter = cssFilterString(this.currentFilter);
    const tile = {
      el, videoEl,
      readyDot: el.querySelector('.ready-dot'),
      connDot: el.querySelector('.conn-dot'),
      nameEl: el.querySelector('.tile-name'),
    };
    this.tiles.set(socketId, tile);
    this._relayout();
    return tile;
  }

  addLocalTile(socketId, name, stream) {
    const tile = this._makeTile(socketId, name, true);
    tile.videoEl.srcObject = stream;
  }

  addRemoteTile(socketId, name, stream) {
    let tile = this.tiles.get(socketId);
    if (!tile) tile = this._makeTile(socketId, name, false);
    tile.videoEl.srcObject = stream;
    this.setConnectionState(socketId, 'connected');
  }

  ensurePlaceholder(socketId, name) {
    if (!this.tiles.has(socketId)) this._makeTile(socketId, name, false);
  }

  removeTile(socketId) {
    const tile = this.tiles.get(socketId);
    if (!tile) return;
    tile.el.remove();
    this.tiles.delete(socketId);
    this._relayout();
  }

  setReady(socketId, ready) {
    const tile = this.tiles.get(socketId);
    if (!tile) return;
    tile.readyDot.classList.toggle('ready-on', !!ready);
  }

  setConnectionState(socketId, state) {
    const tile = this.tiles.get(socketId);
    if (!tile) return;
    tile.connDot.className = 'conn-dot ' + (
      state === 'connected' ? 'conn-connected' :
      state === 'failed' || state === 'disconnected' || state === 'closed' ? 'conn-failed' :
      'conn-connecting'
    );
  }

  setSpeaking(socketId, speaking) {
    const tile = this.tiles.get(socketId);
    if (!tile) return;
    tile.el.classList.toggle('is-speaking', !!speaking);
  }

  applyFilter(filter) {
    this.currentFilter = filter;
    this.tiles.forEach(tile => { tile.videoEl.style.filter = cssFilterString(filter); });
    this.container.parentElement?.style.setProperty('--grain-opacity', filter.grain);
  }

  getVideoEl(socketId) {
    return this.tiles.get(socketId)?.videoEl || null;
  }

  allSocketIds() { return [...this.tiles.keys()]; }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
