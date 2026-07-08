# Lumière Booth — Together (collaborative photo booth)

A real-time, multi-device vintage photo booth: create a room, share a link,
and everyone who joins sees the same synchronized camera, filter, and
countdown — then everyone gets an identical printed strip with everyone's
face on it.

This version needs an actual server (WebRTC needs a signaling channel to
introduce peers to each other), so it's a two-part project:

```
vintage-photobooth-collab/
├── server/            Node.js signaling server (Express + Socket.IO)
│   ├── server.js
│   └── package.json
└── public/            everything served to the browser
    ├── index.html      single page: lobby + room, no page reloads
    ├── css/style.css
    └── js/
        ├── app.js       orchestrator: lobby, sync state machine, capture flow
        ├── signaling.js  Socket.IO client wrapper
        ├── webrtc.js     mesh RTCPeerConnection manager
        ├── grid.js       live video tile grid + per-tile status
        ├── hands.js       MediaPipe Hands wrapper + gesture heuristics
        ├── filters.js    the film presets
        ├── fx.js          canvas FX pipeline used at capture time
        ├── audio.js       synthesized sound effects (Web Audio API)
        └── strip.js       per-shot collage + final strip composition
```

## Run it

```bash
cd vintage-photobooth-collab/server
npm install
npm start
```

Then open `http://localhost:3000` (or your machine's LAN IP, e.g.
`http://192.168.1.20:3000`, so other devices on the same network can join).
To let people join from **outside** your network, deploy the `server/`
folder (which also serves `public/`) to any Node host — Render, Railway,
Fly.io, a VPS, etc. — and share that URL instead of localhost.

Everyone needs camera + mic permission, and the page must be loaded over
`https://` (or `http://localhost` for local testing) — browsers block
camera access on plain `http://` for any other host.

## How the sync works

- **Rooms**: the server keeps a small in-memory record per room (host,
  participant list, current filter/layout/timer, shot index). Nothing about
  video/audio ever passes through the server.
- **Video**: pure peer-to-peer WebRTC mesh. Each participant connects
  directly to every other participant (fine up to the 8-person cap — more
  than that and a mesh gets heavy; you'd want an SFU like mediasoup or LiveKit
  for larger rooms).
- **"Ready"**: each person's own browser runs MediaPipe Hands locally and
  reports a simple ready/not-ready boolean to the room — raw video/landmarks
  never leave the device.
- **Filter / layout / timer**: host-only changes, broadcast to everyone
  instantly over the socket connection.
- **Countdown**: the server sends one shared target timestamp
  (`Date.now() + buffer`) to everyone at once. Each browser independently
  counts down to that exact moment, so — modulo ordinary network jitter —
  everyone's camera fires within a fraction of a second of each other.
- **Capture & compositing**: at zero, each browser renders its own local
  video through the full vintage FX pipeline and sends *only that one small
  compressed frame* to the room. Every browser collects everyone's frame for
  that shot and composites the same "everyone together" collage locally —
  so there's no central image server and no single point of failure, and
  every participant ends up with an identical final strip.

## Gestures

Same five gestures as the solo booth, now scoped per participant:

| Gesture | Effect |
|---|---|
| Both hands raised | Marks *you* ready (green dot on your tile) |
| ✋ Open palm | (reserved — wire up to a "step away" status if you want it) |
| 👍 Thumbs up (host only) | Starts the countdown once everyone is ready |
| Swipe (host only) | Changes the filter for the whole room |
| 🤏 Pinch | Reserved for a live zoom, same as the solo booth |

## Limitations & things to harden before production

- **TURN server**: only public STUN servers are configured. On networks
  with strict NAT/firewalls (many corporate or mobile networks), peers may
  fail to connect directly. Add a TURN server's credentials in
  `public/js/webrtc.js` (`ICE_SERVERS`) for reliable connectivity — services
  like Twilio, Cloudflare Calls, or a self-hosted coturn all work.
- **Mesh scaling**: 8-way mesh means each browser can hold up to 7 outbound
  video streams simultaneously — fine for a photo-booth moment, but sustained
  8-person video calls would benefit from an SFU instead.
- **Room state is in-memory**: restarting the server clears all rooms. For
  production, put room state in Redis if you need multiple server instances
  behind a load balancer (Socket.IO's Redis adapter handles cross-instance
  broadcast).
- **Clock sync for the countdown** relies on each device's system clock
  being reasonably accurate (not NTP-synced between devices) — in practice
  this is close enough for a countdown, but not frame-exact.
- Sound effects are synthesized (no external audio files); MediaPipe Hands
  and the QR code library load from CDN, so the room needs one active
  internet connection per participant.
