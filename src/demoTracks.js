/**
 * Generates 4 high-energy procedural club/party demo tracks via OfflineAudioContext
 * so the user can test DJ Hook Mode, Full Track Mode, and transitions immediately.
 */

function audioBufferToWavBlob(buffer) {
  const numChannels = buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const length = buffer.length * numChannels * 2;
  const arrayBuffer = new ArrayBuffer(44 + length);
  const view = new DataView(arrayBuffer);

  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + length, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * 2, true);
  view.setUint16(32, numChannels * 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, length, true);

  const channels = [];
  for (let c = 0; c < numChannels; c++) channels.push(buffer.getChannelData(c));

  let pos = 44;
  for (let i = 0; i < buffer.length; i++) {
    for (let c = 0; c < numChannels; c++) {
      const sample = Math.max(-1, Math.min(1, channels[c][i]));
      view.setInt16(pos, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      pos += 2;
    }
  }
  return new Blob([arrayBuffer], { type: 'audio/wav' });
}

function scheduleKick(ctx, dest, time, punch = 1.0) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(145 * punch, time);
  osc.frequency.exponentialRampToValueAtTime(42, time + 0.14);
  gain.gain.setValueAtTime(0.85, time);
  gain.gain.exponentialRampToValueAtTime(0.001, time + 0.24);
  osc.connect(gain);
  gain.connect(dest);
  osc.start(time);
  osc.stop(time + 0.25);
}

function scheduleHat(ctx, dest, noiseBuf, time, open = false) {
  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 7200;
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(open ? 0.22 : 0.14, time);
  gain.gain.exponentialRampToValueAtTime(0.001, time + (open ? 0.16 : 0.045));
  src.connect(hp);
  hp.connect(gain);
  gain.connect(dest);
  src.start(time);
  src.stop(time + (open ? 0.17 : 0.05));
}

function scheduleClap(ctx, dest, noiseBuf, time) {
  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = 1850;
  bp.Q.value = 1.4;
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.38, time);
  gain.gain.exponentialRampToValueAtTime(0.001, time + 0.15);
  src.connect(bp);
  bp.connect(gain);
  gain.connect(dest);
  src.start(time);
  src.stop(time + 0.16);
}

function scheduleSynthNote(ctx, dest, time, freq, dur, type = 'sawtooth', vol = 0.2, cutoff = 1800) {
  const osc = ctx.createOscillator();
  const filter = ctx.createBiquadFilter();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, time);
  filter.type = 'lowpass';
  filter.frequency.setValueAtTime(cutoff, time);
  filter.frequency.exponentialRampToValueAtTime(Math.max(240, cutoff * 0.35), time + dur);
  gain.gain.setValueAtTime(0.001, time);
  gain.gain.linearRampToValueAtTime(vol, time + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.001, time + dur);
  osc.connect(filter);
  filter.connect(gain);
  gain.connect(dest);
  osc.start(time);
  osc.stop(time + dur + 0.02);
}

const DEMO_SPECS = [
  {
    id: 'demo_midnight_neon',
    title: 'Midnight Neon (Demo)',
    artist: 'NAUX Studio Synth',
    bpm: 112,
    energy: 'warmup',
    bassNotes: [65.41, 65.41, 77.78, 87.31],
    leadNotes: [261.63, 311.13, 392.0, 466.16, 392.0, 311.13, 349.23, 293.66],
    leadWave: 'triangle',
    cutoff: 1600,
  },
  {
    id: 'demo_pulse_runner',
    title: 'Pulse Runner (Demo)',
    artist: 'NAUX Club Engine',
    bpm: 124,
    energy: 'peak',
    bassNotes: [55.0, 55.0, 65.41, 73.42],
    leadNotes: [440, 523.25, 659.25, 587.33, 440, 523.25, 783.99, 659.25],
    leadWave: 'sawtooth',
    cutoff: 2600,
  },
  {
    id: 'demo_hyperdrive_drop',
    title: 'Hyperdrive Drop (Demo)',
    artist: 'NAUX Mainstage',
    bpm: 128,
    energy: 'banger',
    bassNotes: [49.0, 49.0, 58.27, 65.41],
    leadNotes: [392.0, 466.16, 587.33, 783.99, 698.46, 587.33, 523.25, 466.16],
    leadWave: 'sawtooth',
    cutoff: 3400,
  },
  {
    id: 'demo_velour_afro',
    title: 'Velour Groove (Demo)',
    artist: 'NAUX Rooftop',
    bpm: 118,
    energy: 'peak',
    bassNotes: [61.74, 73.42, 82.41, 73.42],
    leadNotes: [246.94, 293.66, 369.99, 440.0, 369.99, 329.63, 293.66, 246.94],
    leadWave: 'square',
    cutoff: 1900,
  },
];

async function renderDemoSpec(spec) {
  const sampleRate = 44100;
  const duration = 42; // 8s intro + 24s hook drop + 10s outro
  const ctx = new OfflineAudioContext(2, sampleRate * duration, sampleRate);

  const master = ctx.createDynamicsCompressor();
  master.threshold.value = -12;
  master.ratio.value = 4;
  master.connect(ctx.destination);

  const noiseBuf = ctx.createBuffer(1, sampleRate * 0.5, sampleRate);
  const nd = noiseBuf.getChannelData(0);
  for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;

  const beatDur = 60 / spec.bpm;
  const totalBeats = Math.floor(duration / beatDur);

  for (let b = 0; b < totalBeats; b++) {
    const t = b * beatDur;
    const isIntro = t < 8.5;
    const isHook = t >= 8.5 && t < 33;
    const isOutro = t >= 33;

    // Kick & Drums
    if (!isIntro || b % 2 === 0) {
      scheduleKick(ctx, master, t, isHook ? 1.15 : 0.85);
    }
    if (isHook && b % 2 === 1) {
      scheduleClap(ctx, master, noiseBuf, t);
    }
    if (!isOutro) {
      scheduleHat(ctx, master, noiseBuf, t + beatDur * 0.5, isHook);
      if (isHook) scheduleHat(ctx, master, noiseBuf, t + beatDur * 0.25, false);
    }

    // Sub/Bass groove
    const bassFreq = spec.bassNotes[Math.floor(b / 4) % spec.bassNotes.length];
    const bassVol = isHook ? 0.34 : 0.16;
    scheduleSynthNote(ctx, master, t, bassFreq, beatDur * 0.8, 'triangle', bassVol, isHook ? 720 : 380);
    if (isHook) {
      scheduleSynthNote(ctx, master, t + beatDur * 0.5, bassFreq * 2, beatDur * 0.4, 'sawtooth', 0.14, 980);
    }

    // Hook Lead Riff
    if (isHook) {
      const n1 = spec.leadNotes[(b * 2) % spec.leadNotes.length];
      const n2 = spec.leadNotes[(b * 2 + 1) % spec.leadNotes.length];
      scheduleSynthNote(ctx, master, t, n1, beatDur * 0.44, spec.leadWave, 0.17, spec.cutoff);
      scheduleSynthNote(ctx, master, t + beatDur * 0.5, n2, beatDur * 0.42, spec.leadWave, 0.15, spec.cutoff * 0.9);
    } else if (isIntro && b % 2 === 0) {
      const pad = spec.leadNotes[b % spec.leadNotes.length] * 0.5;
      scheduleSynthNote(ctx, master, t, pad, beatDur * 1.6, 'sine', 0.11, 900);
    }
  }

  const rendered = await ctx.startRendering();
  const blob = audioBufferToWavBlob(rendered);
  return { spec, blob, duration };
}

export async function generateDemoTrackBlobs() {
  const results = [];
  for (const spec of DEMO_SPECS) {
    results.push(await renderDemoSpec(spec));
  }
  return results;
}
