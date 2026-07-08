// Two-stage composition:
//   1) buildCollage() — lays every participant's frame from ONE shot into a
//      single "everyone together" image, using the same 2/3/4/5-8 grid
//      rules as the live tile grid.
//   2) renderStrip() — stacks those per-shot collages into a classic
//      photo-booth strip with paper texture, timestamp, room name, caption.

function roundRectPath(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function cellLayout(n, W, H) {
  // returns array of {x,y,w,h} cells matching the live grid's spirit
  const cells = [];
  const gap = W * 0.012;
  if (n <= 1) {
    cells.push({ x: 0, y: 0, w: W, h: H });
  } else if (n === 2) {
    const w = (W - gap) / 2;
    cells.push({ x: 0, y: 0, w, h: H }, { x: w + gap, y: 0, w, h: H });
  } else if (n === 3) {
    // one wide tile on top, two below — "triangular" feel
    const topH = (H - gap) * 0.52;
    const botH = H - gap - topH;
    const w = (W - gap) / 2;
    cells.push({ x: 0, y: 0, w: W, h: topH });
    cells.push({ x: 0, y: topH + gap, w, h: botH });
    cells.push({ x: w + gap, y: topH + gap, w, h: botH });
  } else if (n === 4) {
    const w = (W - gap) / 2, h = (H - gap) / 2;
    cells.push({ x: 0, y: 0, w, h }, { x: w + gap, y: 0, w, h },
               { x: 0, y: h + gap, w, h }, { x: w + gap, y: h + gap, w, h });
  } else {
    // 5-8: responsive grid, 3 cols
    const cols = n <= 6 ? 3 : 4;
    const rows = Math.ceil(n / cols);
    const w = (W - gap * (cols - 1)) / cols;
    const h = (H - gap * (rows - 1)) / rows;
    for (let i = 0; i < n; i++) {
      const col = i % cols, row = Math.floor(i / cols);
      cells.push({ x: col * (w + gap), y: row * (h + gap), w, h });
    }
  }
  return cells;
}

async function loadImage(src) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = rej;
    img.src = src;
  });
}

/**
 * @param {{dataUrl:string|null, name:string}[]} frames
 * @param {number} W target width
 * @param {number} H target height
 */
export async function buildCollage(frames, W = 960, H = 640) {
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#1a110b';
  ctx.fillRect(0, 0, W, H);

  const cells = cellLayout(frames.length, W, H);
  const images = await Promise.all(frames.map(f => f.dataUrl ? loadImage(f.dataUrl).catch(() => null) : Promise.resolve(null)));

  frames.forEach((frame, i) => {
    const { x, y, w, h } = cells[i];
    const r = Math.min(w, h) * 0.035;
    roundRectPath(ctx, x, y, w, h, r);
    ctx.save();
    ctx.clip();
    const img = images[i];
    if (img) {
      const ir = img.width / img.height, cr = w / h;
      let sw, sh, sx, sy;
      if (ir > cr) { sh = img.height; sw = sh * cr; sy = 0; sx = (img.width - sw) / 2; }
      else { sw = img.width; sh = sw / cr; sx = 0; sy = (img.height - sh) / 2; }
      ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
    } else {
      // missing frame placeholder (straggler / dropped connection)
      ctx.fillStyle = '#2b1d14';
      ctx.fillRect(x, y, w, h);
      ctx.fillStyle = 'rgba(241,228,200,0.35)';
      ctx.font = `${Math.floor(h * 0.28)}px sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('🙈', x + w / 2, y + h / 2 - h * 0.06);
    }
    // name chip
    ctx.fillStyle = 'rgba(18,11,8,0.55)';
    const chipH = Math.max(18, h * 0.09);
    ctx.fillRect(x, y + h - chipH, w, chipH);
    ctx.fillStyle = '#f1e4c8';
    ctx.font = `600 ${Math.floor(chipH * 0.52)}px 'Work Sans', sans-serif`;
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText(truncate(frame.name, 18), x + 8, y + h - chipH / 2);
    ctx.restore();

    ctx.strokeStyle = 'rgba(216,180,122,0.4)';
    ctx.lineWidth = Math.max(1, W * 0.0015);
    roundRectPath(ctx, x + 0.5, y + 0.5, w - 1, h - 1, r);
    ctx.stroke();
  });

  return canvas.toDataURL('image/jpeg', 0.92);
}

function truncate(s, n) { return s.length > n ? s.slice(0, n - 1) + '…' : s; }

function paperNoise(ctx, w, h, alpha = 0.035) {
  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (Math.random() - 0.5) * 255 * alpha;
    d[i] += n; d[i + 1] += n; d[i + 2] += n;
  }
  ctx.putImageData(imgData, 0, 0);
}

function formatTimestamp(date) {
  const pad = n => String(n).padStart(2, '0');
  const dateStr = `${pad(date.getMonth() + 1)}/${pad(date.getDate())}/${String(date.getFullYear()).slice(2)}`;
  let h = date.getHours();
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${dateStr}  ${pad(h)}:${pad(date.getMinutes())} ${ampm}`;
}

function wrapCenteredText(ctx, text, cx, y, maxWidth, lineHeight) {
  const words = text.split(' ');
  let line = '';
  const lines = [];
  for (const w of words) {
    const test = line ? line + ' ' + w : w;
    if (ctx.measureText(test).width > maxWidth && line) { lines.push(line); line = w; }
    else line = test;
  }
  if (line) lines.push(line);
  const startY = y - (lines.length - 1) * lineHeight / 2;
  lines.forEach((l, i) => ctx.fillText(l, cx, startY + i * lineHeight));
}

/**
 * @param {HTMLCanvasElement} outCanvas
 * @param {string[]} collageDataUrls one per shot, already-composited "everyone" images
 * @param {{caption?:string, roomName?:string, scale?:number}} opts
 */
export async function renderStrip(outCanvas, collageDataUrls, opts = {}) {
  const scale = opts.scale || 1;
  const n = collageDataUrls.length;

  const photoW = 560 * scale;
  const photoH = 374 * scale;
  const border = 26 * scale;
  const gap = 14 * scale;
  const footerH = 116 * scale;
  const cornerR = 10 * scale;

  const stripW = photoW + border * 2;
  const stripH = border + n * photoH + (n - 1) * gap + footerH;

  outCanvas.width = stripW;
  outCanvas.height = stripH;
  const ctx = outCanvas.getContext('2d');

  ctx.save();
  roundRectPath(ctx, 0, 0, stripW, stripH, 18 * scale);
  ctx.clip();
  const paperGrad = ctx.createLinearGradient(0, 0, stripW, stripH);
  paperGrad.addColorStop(0, '#fbf7ee');
  paperGrad.addColorStop(1, '#f2ead9');
  ctx.fillStyle = paperGrad;
  ctx.fillRect(0, 0, stripW, stripH);

  const images = await Promise.all(collageDataUrls.map(loadImage));

  images.forEach((img, i) => {
    const y = border + i * (photoH + gap);
    roundRectPath(ctx, border, y, photoW, photoH, cornerR);
    ctx.save();
    ctx.clip();
    const ir = img.width / img.height, pr = photoW / photoH;
    let sw, sh, sx, sy;
    if (ir > pr) { sh = img.height; sw = sh * pr; sy = 0; sx = (img.width - sw) / 2; }
    else { sw = img.width; sh = sw / pr; sx = 0; sy = (img.height - sh) / 2; }
    ctx.drawImage(img, sx, sy, sw, sh, border, y, photoW, photoH);
    ctx.restore();
    ctx.strokeStyle = 'rgba(0,0,0,0.08)';
    ctx.lineWidth = 1 * scale;
    roundRectPath(ctx, border + 0.5, y + 0.5, photoW - 1, photoH - 1, cornerR);
    ctx.stroke();
  });

  const footerY = border + n * photoH + (n - 1) * gap;
  ctx.textAlign = 'center';

  ctx.font = `${13 * scale}px 'Space Mono', monospace`;
  ctx.fillStyle = '#3a2c1c';
  ctx.globalAlpha = 0.75;
  const roomLine = opts.roomName ? `${formatTimestamp(new Date())}  ·  ROOM ${opts.roomName}` : formatTimestamp(new Date());
  ctx.fillText(roomLine, stripW / 2, footerY + 24 * scale);
  ctx.globalAlpha = 1;

  if (opts.caption) {
    ctx.font = `italic ${17 * scale}px 'Fraunces', serif`;
    ctx.fillStyle = '#4a3420';
    wrapCenteredText(ctx, opts.caption, stripW / 2, footerY + 52 * scale, stripW - border * 2, 21 * scale);
  }

  ctx.font = `700 ${12 * scale}px 'Work Sans', sans-serif`;
  ctx.fillStyle = '#9b7a45';
  ctx.globalAlpha = 0.9;
  ctx.fillText('L U M I È R E   B O O T H   ·   T O G E T H E R', stripW / 2, stripH - 14 * scale);
  ctx.globalAlpha = 1;

  paperNoise(ctx, stripW, stripH, 0.035);

  ctx.globalAlpha = 0.12;
  for (let i = 0; i < 14; i++) {
    ctx.fillStyle = Math.random() > 0.5 ? '#000' : '#fff';
    ctx.beginPath();
    ctx.arc(Math.random() * stripW, Math.random() * stripH, Math.random() * 1.4 * scale, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  ctx.restore();
  return outCanvas;
}

export function downloadCanvas(canvas, filename) {
  const a = document.createElement('a');
  a.download = filename;
  a.href = canvas.toDataURL('image/png');
  document.body.appendChild(a);
  a.click();
  a.remove();
}
