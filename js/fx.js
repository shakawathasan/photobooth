// Shared canvas rendering pipeline — draws a video source onto a canvas
// with the active filter's full FX stack applied. Used by each participant
// locally to render their own high-quality capture at shot time.

export function drawCover(ctx, source, w, h, offX = 0, offY = 0) {
  const sw = source.videoWidth || source.width;
  const sh = source.videoHeight || source.height;
  if (!sw || !sh) return;
  const sr = sw / sh, dr = w / h;
  let dw, dh, dx, dy;
  if (sr > dr) { dh = h; dw = h * sr; dy = 0; dx = (w - dw) / 2; }
  else { dw = w; dh = w / sr; dx = 0; dy = (h - dh) / 2; }
  ctx.drawImage(source, dx + offX, dy + offY, dw, dh);
}

export function renderFilteredFrame(ctx, videoEl, w, h, filter, t = performance.now(), mirror = true) {
  ctx.save();
  ctx.clearRect(0, 0, w, h);
  if (mirror) { ctx.translate(w, 0); ctx.scale(-1, 1); }

  ctx.save();
  ctx.filter = filter.css;
  drawCover(ctx, videoEl, w, h);
  ctx.restore();

  if (filter.tint) { ctx.fillStyle = filter.tint; ctx.fillRect(0, 0, w, h); }

  if (filter.aberration > 0.15) {
    const off = filter.aberration * (w / 1000);
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    ctx.globalAlpha = 0.16;
    ctx.filter = 'brightness(1.4) saturate(2) sepia(1) hue-rotate(-50deg)';
    drawCover(ctx, videoEl, w, h, off, 0);
    ctx.filter = 'brightness(1.4) saturate(2) sepia(1) hue-rotate(150deg)';
    drawCover(ctx, videoEl, w, h, -off, 0);
    ctx.restore();
  }

  if (filter.fade > 0) { ctx.fillStyle = `rgba(255,255,255,${filter.fade})`; ctx.fillRect(0, 0, w, h); }

  if (filter.burn) {
    const t2 = (t / 4000) % 1;
    const grad = ctx.createRadialGradient(w * (0.1 + t2 * 0.1), h * 0.85, 0, w * (0.1 + t2 * 0.1), h * 0.85, h * 0.9);
    grad.addColorStop(0, 'rgba(255,140,20,0.55)');
    grad.addColorStop(0.4, 'rgba(255,60,0,0.22)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
  }

  if (filter.scanlines) {
    ctx.save();
    ctx.globalAlpha = 0.12;
    ctx.fillStyle = '#000';
    for (let y = 0; y < h; y += 3) ctx.fillRect(0, y, w, 1);
    ctx.restore();
  }

  if (filter.halftone) {
    ctx.save();
    ctx.globalAlpha = 0.06;
    ctx.fillStyle = '#000';
    const step = Math.max(4, w / 220);
    for (let y = 0; y < h; y += step) {
      for (let x = (y / step) % 2 === 0 ? 0 : step / 2; x < w; x += step) {
        ctx.beginPath(); ctx.arc(x, y, step * 0.28, 0, Math.PI * 2); ctx.fill();
      }
    }
    ctx.restore();
  }

  // vignette
  const vg = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.max(w, h) * 0.72);
  vg.addColorStop(0, 'rgba(0,0,0,0)');
  vg.addColorStop(1, `rgba(5,2,1,${0.35 + filter.vignette * 0.5})`);
  ctx.fillStyle = vg;
  ctx.fillRect(0, 0, w, h);

  // grain
  const grainAlpha = Math.floor(filter.grain * 70);
  if (grainAlpha > 0) {
    const gW = Math.max(1, Math.floor(w / 2)), gH = Math.max(1, Math.floor(h / 2));
    const imgData = ctx.createImageData(gW, gH);
    const d = imgData.data;
    for (let i = 0; i < d.length; i += 4) {
      const v = Math.random() * 255;
      d[i] = v; d[i + 1] = v; d[i + 2] = v; d[i + 3] = grainAlpha;
    }
    // draw the small noise field scaled up (cheap, filmic grain look)
    const tmp = document.createElement('canvas');
    tmp.width = gW; tmp.height = gH;
    tmp.getContext('2d').putImageData(imgData, 0, 0);
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(tmp, 0, 0, w, h);
    ctx.restore();
  }

  ctx.restore();
}

export function cssFilterString(filter) {
  return filter.css;
}
