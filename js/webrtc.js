// Manages one RTCPeerConnection per remote participant (mesh topology,
// fine up to the room's 8-participant cap). To avoid offer/answer glare
// without full "perfect negotiation" complexity, only the *joining*
// participant ever creates offers — everyone already in the room simply
// answers. Renegotiation isn't needed here since tracks are fixed at join.

const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  // For reliable connectivity across restrictive NATs/firewalls in
  // production, add a TURN server here, e.g.:
  // { urls: 'turn:your-turn-host:3478', username: '...', credential: '...' }
];

export class PeerManager {
  /**
   * @param {MediaStream} localStream
   * @param {import('./signaling.js').Signaling} signaling
   * @param {{onTrack:(id:string, stream:MediaStream)=>void, onState:(id:string,state:string)=>void, onClose:(id:string)=>void}} callbacks
   */
  constructor(localStream, signaling, callbacks) {
    this.localStream = localStream;
    this.signaling = signaling;
    this.callbacks = callbacks;
    this.peers = new Map(); // socketId -> { pc, candidateQueue }

    signaling.on('signal', ({ from, data }) => this._handleSignal(from, data));
  }

  _createPeer(socketId) {
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    const entry = { pc, candidateQueue: [], remoteDescSet: false };
    this.peers.set(socketId, entry);

    this.localStream.getTracks().forEach(track => pc.addTrack(track, this.localStream));

    pc.onicecandidate = (e) => {
      if (e.candidate) this.signaling.sendSignal(socketId, { type: 'candidate', candidate: e.candidate });
    };
    pc.ontrack = (e) => this.callbacks.onTrack(socketId, e.streams[0]);
    pc.onconnectionstatechange = () => this.callbacks.onState(socketId, pc.connectionState);

    return entry;
  }

  /** Called by a newly-joined client for every peer already in the room. */
  async offerTo(socketId) {
    const { pc } = this._createPeer(socketId);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    this.signaling.sendSignal(socketId, { type: 'offer', sdp: pc.localDescription });
  }

  async _handleSignal(from, data) {
    let entry = this.peers.get(from);

    if (data.type === 'offer') {
      if (!entry) entry = this._createPeer(from);
      await entry.pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
      entry.remoteDescSet = true;
      await this._flushCandidates(entry);
      const answer = await entry.pc.createAnswer();
      await entry.pc.setLocalDescription(answer);
      this.signaling.sendSignal(from, { type: 'answer', sdp: entry.pc.localDescription });
    } else if (data.type === 'answer') {
      if (!entry) return;
      await entry.pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
      entry.remoteDescSet = true;
      await this._flushCandidates(entry);
    } else if (data.type === 'candidate') {
      if (!entry) return; // shouldn't happen given join ordering, but guard anyway
      if (entry.remoteDescSet) {
        try { await entry.pc.addIceCandidate(new RTCIceCandidate(data.candidate)); } catch (e) { /* ignore */ }
      } else {
        entry.candidateQueue.push(data.candidate);
      }
    }
  }

  async _flushCandidates(entry) {
    while (entry.candidateQueue.length) {
      const c = entry.candidateQueue.shift();
      try { await entry.pc.addIceCandidate(new RTCIceCandidate(c)); } catch (e) { /* ignore */ }
    }
  }

  closePeer(socketId) {
    const entry = this.peers.get(socketId);
    if (!entry) return;
    entry.pc.close();
    this.peers.delete(socketId);
    this.callbacks.onClose(socketId);
  }

  closeAll() {
    [...this.peers.keys()].forEach(id => this.closePeer(id));
  }

  setLocalMuted(camOn, micOn) {
    this.localStream.getVideoTracks().forEach(t => t.enabled = camOn);
    this.localStream.getAudioTracks().forEach(t => t.enabled = micOn);
  }
}
