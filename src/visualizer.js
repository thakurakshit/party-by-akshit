/**
 * Canvas visualizers for:
 * 1. Live club audio-reactive backdrop (Spectrum Bars, Pulse Horizon, Neon Oscilloscope, Minimal)
 * 2. Active Deck Waveform with Hook Window & Playhead
 * 3. Track Editor Waveform with interactive Hook Start / End markers
 */

function getCssVar(name, fallback) {
  return getComputedStyle(document.body).getPropertyValue(name).trim() || fallback;
}

export class ClubVisualizer {
  constructor(canvas, engine) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.engine = engine;
    this.style = 'bars';
    this.freqData = new Uint8Array(128);
    this.timeData = new Uint8Array(128);
    this.running = false;
    this.accent = '#00e5ff';
    this.accent2 = '#ff3b8b';
    this.cachedGrad = null;
    this.lastDrawMs = 0;
    this.clearedIdle = false;
  }

  refreshThemeColors() {
    this.accent = getCssVar('--accent', '#00e5ff');
    this.accent2 = getCssVar('--accent-2', '#ff3b8b');
    this.cachedGrad = null;
  }

  setStyle(style) {
    this.style = style || 'bars';
    this.refreshThemeColors();
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.refreshThemeColors();
    const loop = (now) => {
      if (!this.running) return;
      if (now - this.lastDrawMs >= 36) {
        this.lastDrawMs = now;
        this.draw();
      }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  draw() {
    const { canvas, ctx } = this;
    // Skip expensive canvas painting whenever tab is hidden or desktop panel is collapsed on mobile
    if (document.hidden || !canvas || canvas.offsetParent === null) return;

    const w = canvas.width;
    const h = canvas.height;
    const hasData = this.engine.getAnalyserData(this.freqData, this.timeData);
    if (!hasData || this.style === 'minimal') {
      if (!this.clearedIdle) {
        ctx.clearRect(0, 0, w, h);
        this.clearedIdle = true;
      }
      return;
    }
    this.clearedIdle = false;
    ctx.clearRect(0, 0, w, h);

    const accent = this.accent;
    const accent2 = this.accent2;

    if (this.style === 'bars') {
      if (!this.cachedGrad) {
        const g = ctx.createLinearGradient(0, h, 0, 0);
        g.addColorStop(0, accent + '66');
        g.addColorStop(1, accent2 + 'cc');
        this.cachedGrad = g;
      }
      ctx.fillStyle = this.cachedGrad;
      const bars = 48;
      const barW = w / bars;
      for (let i = 0; i < bars; i++) {
        const val = this.freqData[i] / 255;
        const bh = Math.max(4, val * h * 0.9);
        ctx.fillRect(i * barW + 2, h - bh, Math.max(2, barW - 4), bh);
      }
      return;
    }

    let bassSum = 0;
    for (let i = 0; i < 8; i++) bassSum += this.freqData[i];
    const bassNorm = Math.min(1, bassSum / (8 * 255));

    if (this.style === 'pulse') {
      const cx = w / 2;
      const cy = h * 0.52;
      const r = 45 + bassNorm * 85;
      const grad = ctx.createRadialGradient(cx, cy, 8, cx, cy, r * 2.2);
      grad.addColorStop(0, accent2 + '66');
      grad.addColorStop(0.5, accent + '33');
      grad.addColorStop(1, 'transparent');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);

      ctx.strokeStyle = accent + '88';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
      return;
    }

    if (this.style === 'wave') {
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = accent;
      ctx.beginPath();
      const slice = w / this.timeData.length;
      for (let i = 0; i < this.timeData.length; i++) {
        const v = this.timeData[i] / 128.0;
        const y = (v * h) / 2;
        if (i === 0) ctx.moveTo(0, y);
        else ctx.lineTo(i * slice, y);
      }
      ctx.stroke();
    }
  }
}

export function drawWaveformCanvas(canvas, track, {
  currentTime = 0,
  hookStart = 0,
  hookEnd = 35,
  showFullMode = false,
} = {}) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  const accent = getCssVar('--accent', '#00f0ff');
  const accent2 = getCssVar('--accent-2', '#ff2a85');
  const peaks = track?.peaks?.length ? track.peaks : new Array(160).fill(0.18);
  const dur = track?.duration || 1;

  // Highlight Hook Zone
  if (!showFullMode && dur > 0) {
    const x1 = Math.max(0, (hookStart / dur) * w);
    const x2 = Math.min(w, (hookEnd / dur) * w);
    ctx.fillStyle = accent + '24';
    ctx.fillRect(x1, 0, Math.max(4, x2 - x1), h);
    ctx.fillStyle = accent;
    ctx.fillRect(x1, 0, 2, h);
    ctx.fillRect(Math.max(x1, x2 - 2), 0, 2, h);
  }

  const barW = w / peaks.length;
  const playRatio = dur > 0 ? Math.min(1, Math.max(0, currentTime / dur)) : 0;

  for (let i = 0; i < peaks.length; i++) {
    const p = peaks[i];
    const barH = Math.max(3, p * (h - 10));
    const x = i * barW;
    const y = (h - barH) / 2;
    const ratio = i / peaks.length;

    const inHook = !showFullMode && ratio >= hookStart / dur && ratio <= hookEnd / dur;
    if (ratio <= playRatio) {
      ctx.fillStyle = accent2;
    } else if (inHook) {
      ctx.fillStyle = accent;
    } else {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.25)';
    }
    ctx.fillRect(x, y, Math.max(1.5, barW - 1.2), barH);
  }

  // Playhead
  if (track) {
    const px = playRatio * w;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(px - 1, 0, 2.5, h);
  }
}
