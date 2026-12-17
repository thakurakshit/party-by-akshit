/**
 * Web Audio analyzer: computes waveform peaks, estimates BPM,
 * locates the highest-energy Hook/Drop window, and classifies vibe energy.
 */

let sharedDecodeCtx = null;

export function getDecodeContext() {
  if (!sharedDecodeCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    sharedDecodeCtx = new Ctx();
  }
  return sharedDecodeCtx;
}

/**
 * Decode an audio Blob or ArrayBuffer into an AudioBuffer.
 */
export async function decodeAudioBlob(blobOrBuffer) {
  const ctx = getDecodeContext();
  const arrayBuffer = blobOrBuffer instanceof ArrayBuffer
    ? blobOrBuffer
    : await blobOrBuffer.arrayBuffer();
  return ctx.decodeAudioData(arrayBuffer.slice(0));
}

/**
 * Extract normalized peak bars for waveform rendering.
 */
export function extractWaveformPeaks(audioBuffer, barCount = 220) {
  const channel = audioBuffer.getChannelData(0);
  const blockSize = Math.max(1, Math.floor(channel.length / barCount));
  const peaks = new Array(barCount).fill(0);
  let maxPeak = 0.001;

  for (let i = 0; i < barCount; i++) {
    const start = i * blockSize;
    const end = Math.min(channel.length, start + blockSize);
    const step = Math.max(1, Math.floor((end - start) / 64));
    let peak = 0;
    for (let j = start; j < end; j += step) {
      const abs = Math.abs(channel[j]);
      if (abs > peak) peak = abs;
    }
    peaks[i] = peak;
    if (peak > maxPeak) maxPeak = peak;
  }

  return peaks.map((p) => Number((p / maxPeak).toFixed(3)));
}

/**
 * Estimate BPM using short-window energy onset autocorrelation.
 */
export function estimateBpm(audioBuffer) {
  const sampleRate = audioBuffer.sampleRate;
  const data = audioBuffer.getChannelData(0);
  // Analyze up to 45 seconds from the middle for speed & accuracy
  const maxSamples = Math.min(data.length, sampleRate * 45);
  const offset = Math.max(0, Math.floor((data.length - maxSamples) / 2));

  const hop = Math.floor(sampleRate * 0.02); // 50 fps envelope
  const fps = sampleRate / hop;
  const frames = Math.floor(maxSamples / hop);
  if (frames < 100) return 120;

  const energies = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    const base = offset + i * hop;
    for (let k = 0; k < hop; k += 4) {
      const v = data[base + k];
      sum += v * v;
    }
    energies[i] = Math.sqrt(sum / (hop / 4));
  }

  // Positive first-order difference = onset flux
  const onset = new Float32Array(frames);
  for (let i = 1; i < frames; i++) {
    onset[i] = Math.max(0, energies[i] - energies[i - 1]);
  }

  const minBpm = 78;
  const maxBpm = 158;
  const minLag = Math.floor((60 * fps) / maxBpm);
  const maxLag = Math.ceil((60 * fps) / minBpm);

  let bestLag = Math.round((60 * fps) / 122);
  let bestScore = -1;

  for (let lag = minLag; lag <= maxLag; lag++) {
    let corr = 0;
    for (let i = 0; i < frames - lag; i++) {
      corr += onset[i] * onset[i + lag];
    }
    // Slight preference toward common dance/pop tempo range (95-135 BPM)
    const bpmCandidate = (60 * fps) / lag;
    const weight = bpmCandidate >= 92 && bpmCandidate <= 136 ? 1.12 : 1.0;
    const score = corr * weight;
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }

  let bpm = Math.round((60 * fps) / bestLag);
  if (bpm < 78) bpm *= 2;
  if (bpm > 160) bpm = Math.round(bpm / 2);
  return bpm;
}

/**
 * Locate the highest-energy Hook / Drop window and classify track energy.
 */
export function detectHookAndEnergy(audioBuffer, bpm = 120, defaultHookLen = 35) {
  const duration = audioBuffer.duration;
  const sr = audioBuffer.sampleRate;
  const data = audioBuffer.getChannelData(0);
  const secCount = Math.max(1, Math.floor(duration));
  const secRms = new Float32Array(secCount);

  let totalRms = 0;
  let peakRms = 0;

  for (let s = 0; s < secCount; s++) {
    const start = s * sr;
    const end = Math.min(data.length, start + sr);
    const stride = Math.max(1, Math.floor((end - start) / 400));
    let sum = 0;
    let count = 0;
    for (let j = start; j < end; j += stride) {
      const v = data[j];
      sum += v * v;
      count++;
    }
    const rms = Math.sqrt(sum / Math.max(1, count));
    secRms[s] = rms;
    totalRms += rms;
    if (rms > peakRms) peakRms = rms;
  }

  const avgRms = totalRms / secCount;

  // Find best hook start within [10%, 78%] of track (or from 0 if short track)
  const hookLen = Math.min(defaultHookLen, Math.max(12, Math.floor(duration * 0.65)));
  let hookStart = 0;

  if (duration > 20) {
    const minStart = Math.floor(duration * 0.08);
    const maxStart = Math.max(minStart, Math.floor(duration - hookLen - 2));
    let bestWindowSum = -1;

    for (let s = minStart; s <= maxStart; s++) {
      let winSum = 0;
      const winEnd = Math.min(secCount, s + hookLen);
      for (let k = s; k < winEnd; k++) {
        winSum += secRms[k];
      }
      if (winSum > bestWindowSum) {
        bestWindowSum = winSum;
        hookStart = s;
      }
    }

    // Refine hookStart backward slightly if energy surges right inside the first 3 seconds
    const threshold = avgRms * 1.05;
    for (let probe = Math.max(0, hookStart - 2); probe <= Math.min(secCount - 1, hookStart + 3); probe++) {
      if (secRms[probe] >= threshold) {
        hookStart = probe;
        break;
      }
    }
  }

  const hookEnd = Math.min(duration, hookStart + hookLen);

  // Energy classification combining average loudness & BPM
  const score = avgRms * 2.2 + (bpm - 95) / 140;
  let energy = 'peak';
  if (score < 0.42 && bpm < 116) energy = 'warmup';
  else if (score >= 0.66 || bpm >= 126) energy = 'banger';

  return {
    duration,
    hookStart: Number(hookStart.toFixed(1)),
    hookEnd: Number(hookEnd.toFixed(1)),
    energy,
  };
}

/**
 * Full analysis pipeline for an AudioBuffer.
 */
export function analyzeAudioBuffer(audioBuffer, defaultHookLen = 35) {
  const peaks = extractWaveformPeaks(audioBuffer, 220);
  const bpm = estimateBpm(audioBuffer);
  const { duration, hookStart, hookEnd, energy } = detectHookAndEnergy(audioBuffer, bpm, defaultHookLen);
  return { duration, peaks, bpm, hookStart, hookEnd, energy };
}

/**
 * Parse clean title & artist from an audio filename.
 */
export function parseFilenameMeta(filename) {
  const base = filename.replace(/\.[^/.]+$/, '').replace(/_/g, ' ').trim();
  const parts = base.split(/\s+[-–—]\s+/);
  if (parts.length >= 2) {
    return { artist: parts[0].trim(), title: parts.slice(1).join(' - ').trim() };
  }
  return { artist: 'Custom Upload', title: base || 'Untitled Track' };
}
