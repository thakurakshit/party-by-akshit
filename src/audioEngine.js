/**
 * Hybrid Dual-Deck Auto-DJ Engine (Web Audio + YouTube IFrame API)
 * Supports sample-accurate Hook Mode, Full Track Mode, smooth crossfading
 * across both YouTube streams and local audio files, plus 5 Web Audio DJ transitions.
 */

let ytApiPromise = null;
const IS_IOS = typeof navigator !== 'undefined' && (
  /iPad|iPhone|iPod/.test(navigator.userAgent || '')
  || (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1)
);

function loadYouTubeIframeAPI() {
  if (window.YT && window.YT.Player) return Promise.resolve(window.YT);
  if (ytApiPromise) return ytApiPromise;
  ytApiPromise = new Promise((resolve) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      if (typeof prev === 'function') prev();
      resolve(window.YT);
    };
    const tag = document.createElement('script');
    tag.src = 'https://www.youtube.com/iframe_api';
    document.head.appendChild(tag);
  });
  return ytApiPromise;
}

export class AutoDJEngine {
  constructor({ onStateChange, onNeedNextTrack, onError, onTrackDurationUpdate, onTrackPlaybackBlocked }) {
    this.onStateChange = onStateChange;
    this.onNeedNextTrack = onNeedNextTrack;
    this.onError = onError;
    this.onTrackDurationUpdate = onTrackDurationUpdate;
    this.onTrackPlaybackBlocked = onTrackPlaybackBlocked;

    this.ctx = null;
    this.masterGain = null;
    this.masterLimiter = null;
    this.analyser = null;

    this.decks = { A: null, B: null };
    this.ytPlayers = { A: null, B: null };
    this.ytReady = { A: false, B: false };
    this.activeDeckId = 'A';
    this.isTransitioning = false;
    this.transitionTimer = null;
    this.ytFadeInterval = null;
    this.monitorInterval = null;
    this.crossfader = 0; // 0 = Deck A, 100 = Deck B

    this.settings = {
      playMode: 'hook',
      fullAutoContinue: false,
      hookDuration: 35,
      crossfadeSec: 6,
      transitionStyle: 'bass-swap',
      masterVolume: 0.9,
    };

    this._ensureDeckObjects();
  }

  _ensureDeckObjects() {
    if (!this.decks.A) this.decks.A = this._createEmptyDeck('A');
    if (!this.decks.B) this.decks.B = this._createEmptyDeck('B');
  }

  _createEmptyDeck(id) {
    return {
      id,
      input: null,
      lowEQ: null,
      midEQ: null,
      highEQ: null,
      fxFilter: null,
      channelGain: null,
      delayNode: null,
      delayFeedback: null,
      delayWet: null,
      track: null,
      buffer: null,
      source: null,
      htmlAudio: null,
      ytVideoId: null,
      ytPlaying: false,
      ytCurrentTime: 0,
      duration: 0,
      isPlaying: false,
      startCtxTime: 0,
      startOffset: 0,
      pausedAt: 0,
      playFullOverride: false,
      transitionTriggered: false,
    };
  }

  ensureContext() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return;
    }
    const Ctx = window.AudioContext || window.webkitAudioContext;
    this.ctx = new Ctx();

    this.masterLimiter = this.ctx.createDynamicsCompressor();
    this.masterLimiter.threshold.value = -3;
    this.masterLimiter.knee.value = 12;
    this.masterLimiter.ratio.value = 6;
    this.masterLimiter.attack.value = 0.003;
    this.masterLimiter.release.value = 0.15;

    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.settings.masterVolume ?? 0.9;

    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 256;
    this.analyser.smoothingTimeConstant = 0.78;

    this.masterLimiter.connect(this.masterGain);
    this.masterGain.connect(this.analyser);
    this.analyser.connect(this.ctx.destination);

    this._attachAudioNodes(this.decks.A);
    this._attachAudioNodes(this.decks.B);
  }

  _attachAudioNodes(deck) {
    const ctx = this.ctx;
    const input = ctx.createGain();
    const lowEQ = ctx.createBiquadFilter();
    lowEQ.type = 'lowshelf';
    lowEQ.frequency.value = 230;

    const midEQ = ctx.createBiquadFilter();
    midEQ.type = 'peaking';
    midEQ.frequency.value = 1000;
    midEQ.Q.value = 0.9;

    const highEQ = ctx.createBiquadFilter();
    highEQ.type = 'highshelf';
    highEQ.frequency.value = 4200;

    const fxFilter = ctx.createBiquadFilter();
    fxFilter.type = 'highpass';
    fxFilter.frequency.value = 20;

    const channelGain = ctx.createGain();
    channelGain.gain.value = deck.id === 'A' ? 1 : 0;

    const delayNode = ctx.createDelay(1.0);
    delayNode.delayTime.value = 0.375;
    const delayFeedback = ctx.createGain();
    delayFeedback.gain.value = 0.42;
    const delayWet = ctx.createGain();
    delayWet.gain.value = 0;

    input.connect(lowEQ);
    lowEQ.connect(midEQ);
    midEQ.connect(highEQ);
    highEQ.connect(fxFilter);
    fxFilter.connect(channelGain);
    channelGain.connect(this.masterLimiter);

    fxFilter.connect(delayNode);
    delayNode.connect(delayFeedback);
    delayFeedback.connect(delayNode);
    delayNode.connect(delayWet);
    delayWet.connect(this.masterLimiter);

    Object.assign(deck, {
      input, lowEQ, midEQ, highEQ, fxFilter, channelGain,
      delayNode, delayFeedback, delayWet,
    });
  }

  async _ensureYouTubePlayer(deckId) {
    if (this.ytPlayers[deckId] && this.ytReady[deckId]) {
      return this.ytPlayers[deckId];
    }
    const YT = await loadYouTubeIframeAPI();
    if (this.ytPlayers[deckId]) {
      // Wait briefly if already initializing
      for (let i = 0; i < 30; i++) {
        if (this.ytReady[deckId]) return this.ytPlayers[deckId];
        await new Promise((r) => setTimeout(r, 100));
      }
      return this.ytPlayers[deckId];
    }

    const mount = document.getElementById('ytDecksMount');
    let el = document.getElementById(`ytPlayer${deckId}`);
    if (!el && mount) {
      el = document.createElement('div');
      el.id = `ytPlayer${deckId}`;
      mount.appendChild(el);
    }

    return new Promise((resolve) => {
      const player = new YT.Player(`ytPlayer${deckId}`, {
        height: '180',
        width: '320',
        playerVars: {
          autoplay: 0,
          controls: 0,
          disablekb: 1,
          fs: 0,
          modestbranding: 1,
          rel: 0,
          playsinline: 1,
          origin: window.location.origin,
        },
        events: {
          onReady: () => {
            this.ytReady[deckId] = true;
            player.setVolume(Math.round((this.settings.masterVolume ?? 0.9) * 100));
            resolve(player);
          },
          onStateChange: (ev) => {
            const deck = this.decks[deckId];
            if (!deck || deck.track?.sourceType !== 'youtube') return;
            if (ev.data === YT.PlayerState.PLAYING) {
              deck.isPlaying = true;
              deck.ytPlaying = true;
              const d = player.getDuration?.();
              if (d && d > 10 && Math.abs(d - (deck.duration || 0)) > 2) {
                deck.duration = d;
                if (deck.track) {
                  deck.track.duration = d;
                  this.onTrackDurationUpdate?.(deck.track.id, d);
                }
              }
            } else if (ev.data === YT.PlayerState.PAUSED) {
              const seeking = deck.seekLockUntil && performance.now() < deck.seekLockUntil;
              if (!seeking && deck.id === this.activeDeckId && !this.isTransitioning) {
                deck.isPlaying = false;
                deck.ytPlaying = false;
              }
            } else if (ev.data === YT.PlayerState.ENDED) {
              deck.isPlaying = false;
              deck.ytPlaying = false;
              if (deck.id === this.activeDeckId && !this.isTransitioning) {
                const isManualStop = this.settings.playMode === 'full' && !this.settings.fullAutoContinue;
                if (!isManualStop) {
                  this.triggerMixNext(1.2);
                } else {
                  deck.pausedAt = deck.duration;
                  this._emitState();
                }
              }
            }
          },
          onError: (ev) => {
            const deck = this.decks[deckId];
            if (deck?.track?.sourceType === 'youtube' && deck.id === this.activeDeckId) {
              deck.isPlaying = false;
              deck.ytPlaying = false;
              if (typeof this.onTrackPlaybackBlocked === 'function') {
                this.onTrackPlaybackBlocked(deck.track, ev.data);
              } else {
                this.onError?.(`"${deck.track.title}" blocked embed playback (code ${ev.data}) — auto-skipping to next track!`);
                setTimeout(() => this.triggerMixNext(0.5), 300);
              }
            }
          },
        },
      });
      this.ytPlayers[deckId] = player;
    });
  }

  updateSettings(newSettings) {
    this.settings = { ...this.settings, ...newSettings };
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.settings.masterVolume, this.ctx.currentTime, 0.03);
    }
    this._syncActiveYtVolume();
    this._emitState();
  }

  setMasterVolume(vol) {
    const safeVol = Math.max(0, Math.min(1, Number(vol) || 0));
    this.settings.masterVolume = safeVol;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(safeVol, this.ctx.currentTime, 0.03);
    }
    this._syncActiveYtVolume();
    if (!this.isTransitioning) {
      const active = this.decks[this.activeDeckId];
      if (active?.htmlAudio) {
        try { active.htmlAudio.volume = safeVol; } catch (_) {}
      }
    }
  }

  _syncActiveYtVolume() {
    if (this.isTransitioning) return;
    const active = this.decks[this.activeDeckId];
    if (active?.track?.sourceType === 'youtube' && this.ytPlayers[this.activeDeckId] && this.ytReady[this.activeDeckId]) {
      this.ytPlayers[this.activeDeckId].setVolume(Math.round((this.settings.masterVolume ?? 0.9) * 100));
    }
  }

  _resetDeckFilters(deck) {
    if (!this.ctx || !deck?.lowEQ) return;
    const now = this.ctx.currentTime;
    deck.lowEQ.gain.cancelScheduledValues(now);
    deck.midEQ.gain.cancelScheduledValues(now);
    deck.highEQ.gain.cancelScheduledValues(now);
    deck.fxFilter.frequency.cancelScheduledValues(now);
    deck.delayWet.gain.cancelScheduledValues(now);
    deck.channelGain.gain.cancelScheduledValues(now);

    deck.lowEQ.gain.setValueAtTime(0, now);
    deck.midEQ.gain.setValueAtTime(0, now);
    deck.highEQ.gain.setValueAtTime(0, now);
    deck.fxFilter.type = 'highpass';
    deck.fxFilter.frequency.setValueAtTime(20, now);
    deck.delayWet.gain.setValueAtTime(0, now);
  }

  _stopDeckSource(deck) {
    if (!deck) return;
    if (deck.source) {
      try {
        deck.source.onended = null;
        deck.source.stop();
        deck.source.disconnect();
      } catch (_) {}
      deck.source = null;
    }
    if (deck.htmlAudio) {
      try {
        deck.htmlAudio.onended = null;
        deck.htmlAudio.pause();
      } catch (_) {}
    }
    const yt = this.ytPlayers[deck.id];
    if (yt && this.ytReady[deck.id] && deck.track?.sourceType === 'youtube') {
      try { yt.pauseVideo(); } catch (_) {}
    }
    deck.isPlaying = false;
    deck.ytPlaying = false;
  }

  async _prepareDeckTrack(deck, track) {
    this._stopDeckSource(deck);
    if (deck.htmlAudio) {
      deck.htmlAudio.src = '';
      deck.htmlAudio = null;
    }
    deck.track = track;
    deck.buffer = null;
    deck.ytVideoId = null;
    deck.playFullOverride = Boolean(track.playFullDefault);
    deck.transitionTriggered = false;
    deck.pausedAt = 0;

    if (track.sourceType === 'youtube' && track.videoId) {
      deck.ytVideoId = track.videoId;
      deck.duration = track.duration || 180;
      await this._ensureYouTubePlayer(deck.id);
      return;
    }

    if (track.blob) {
      this.ensureContext();
      const ab = await track.blob.arrayBuffer();
      deck.buffer = await this.ctx.decodeAudioData(ab.slice(0));
      deck.duration = deck.buffer.duration;
      return;
    }

    if (track.url) {
      // Stream remote URLs (JioSaavn AAC/MP4, audio links) IMMEDIATELY on tap without blocking 2.5s on canplay
      const audio = new Audio();
      audio.preload = 'auto';
      audio.playsInline = true;
      audio.setAttribute?.('playsinline', '');
      audio.src = track.url;
      audio.addEventListener('loadedmetadata', () => {
        if (Number.isFinite(audio.duration) && audio.duration > 0) {
          deck.duration = audio.duration;
          if (deck.track?.id === track.id) {
            this.onTrackDurationUpdate?.(track.id, audio.duration);
          }
        }
      }, { once: true });
      deck.htmlAudio = audio;
      deck.duration = track.duration || 180;
    }
  }

  _computeStartOffset(track, forceFull = false) {
    if (forceFull || this.settings.playMode === 'full' || track.playFullDefault) {
      return 0;
    }
    return Math.max(0, Math.min((track.duration || 120) - 10, track.hookStart || 0));
  }

  getDeckMixOutTime(deck) {
    if (!deck || !deck.track) return 0;
    const dur = deck.duration || deck.track.duration || 0;
    if (dur <= 0) return 0;

    const isFull = this.settings.playMode === 'full' || deck.track.playFullDefault || deck.playFullOverride;
    if (isFull && !this.settings.fullAutoContinue && this.settings.playMode === 'full') {
      return 0; // Manual / Play-by-will: play completely to the end without auto-mixing
    }

    const fade = Math.min(this.settings.crossfadeSec, dur * 0.35);

    if (isFull) {
      return Math.max(1, dur - fade);
    }

    const start = deck.track.hookStart || 0;
    const targetHookEnd = deck.track.customHook && deck.track.hookEnd > start + 6
      ? Math.min(dur, deck.track.hookEnd)
      : Math.min(dur, start + this.settings.hookDuration);

    return Math.max(start + 6, targetHookEnd - Math.min(fade, 8));
  }

  getDeckTime(deck) {
    if (!deck) return 0;
    if (deck.track?.sourceType === 'youtube') {
      if (!deck.isPlaying) {
        return deck.pausedAt ?? deck.ytCurrentTime ?? 0;
      }
      const yt = this.ytPlayers[deck.id];
      const hasLock = deck.seekLockUntil && performance.now() < deck.seekLockUntil;
      if (yt && this.ytReady[deck.id] && typeof yt.getCurrentTime === 'function') {
        const t = yt.getCurrentTime();
        if (Number.isFinite(t) && t >= 0) {
          if (hasLock) {
            if (Math.abs(t - (deck.seekTargetSec ?? t)) <= 2.5) {
              deck.seekLockUntil = 0;
              deck.ytCurrentTime = t;
            }
          } else {
            deck.ytCurrentTime = t;
          }
        }
      }
      return deck.ytCurrentTime || 0;
    }
    if (deck.htmlAudio) {
      if (!deck.isPlaying) return deck.pausedAt ?? deck.htmlAudio.currentTime ?? 0;
      const t = deck.htmlAudio.currentTime;
      if (deck.seekLockUntil && performance.now() < deck.seekLockUntil) {
        if (Math.abs(t - (deck.seekTargetSec ?? t)) <= 1.5) {
          deck.seekLockUntil = 0;
        } else {
          return deck.seekTargetSec ?? 0;
        }
      }
      return Number.isFinite(t) ? t : (deck.pausedAt || 0);
    }
    if (!deck.isPlaying || !this.ctx || !deck.source) return deck.pausedAt || 0;
    return Math.min(deck.duration, Math.max(0, this.ctx.currentTime - deck.startCtxTime + deck.startOffset));
  }

  _startDeckPlayback(deck, offsetSec = 0, initialYtVol = null) {
    this._stopDeckSource(deck);
    const dur = deck.duration || 180;
    const safeOffset = Math.max(0, Math.min(Math.max(0, dur - 1), offsetSec));

    if (deck.track?.sourceType === 'youtube' && deck.ytVideoId) {
      const yt = this.ytPlayers[deck.id];
      if (!yt || !this.ytReady[deck.id]) return;
      const vol = initialYtVol !== null
        ? initialYtVol
        : (deck.id === this.activeDeckId || this.isTransitioning ? Math.round(this.settings.masterVolume * 100) : 0);
      yt.setVolume(vol);
      deck.ytCurrentTime = safeOffset;
      deck.startOffset = safeOffset;
      deck.pausedAt = safeOffset;
      deck.seekTargetSec = safeOffset;
      deck.seekLockUntil = performance.now() + 1800;
      deck.isPlaying = true;
      yt.loadVideoById({ videoId: deck.ytVideoId, startSeconds: safeOffset });
      yt.playVideo();
      return;
    }

    if (deck.buffer) {
      const src = this.ctx.createBufferSource();
      src.buffer = deck.buffer;
      src.connect(deck.input);
      src.onended = () => {
        if (deck.source === src && deck.isPlaying) {
          deck.isPlaying = false;
          deck.pausedAt = deck.duration;
          if (deck.id === this.activeDeckId && !this.isTransitioning) {
            const isManualStop = this.settings.playMode === 'full' && !this.settings.fullAutoContinue;
            if (!isManualStop) this.triggerMixNext(0.8);
            else this._emitState();
          }
        }
      };
      deck.source = src;
      deck.startCtxTime = this.ctx.currentTime;
      deck.startOffset = safeOffset;
      deck.pausedAt = safeOffset;
      deck.isPlaying = true;
      src.start(0, safeOffset);
    } else if (deck.htmlAudio) {
      try { deck.htmlAudio.currentTime = safeOffset; } catch (_) {}
      deck.htmlAudio.volume = (deck.id === this.activeDeckId || this.isTransitioning)
        ? (initialYtVol !== null ? initialYtVol / 100 : (this.settings.masterVolume ?? 0.9))
        : 0;
      deck.htmlAudio.onended = () => {
        if (deck.isPlaying) {
          deck.isPlaying = false;
          deck.pausedAt = deck.duration;
          if (deck.id === this.activeDeckId && !this.isTransitioning) {
            const isManualStop = this.settings.playMode === 'full' && !this.settings.fullAutoContinue;
            if (!isManualStop) this.triggerMixNext(0.8);
            else this._emitState();
          }
        }
      };
      deck.htmlAudio.play().catch((err) => this.onError?.(err.message));
      deck.startCtxTime = this.ctx ? this.ctx.currentTime : 0;
      deck.startOffset = safeOffset;
      deck.pausedAt = safeOffset;
      deck.isPlaying = true;
    }
  }

  warmUpYouTube() {
    if (this.ytPlayers.A || this._ytWarming) return;
    this._ytWarming = true;
    this._ensureYouTubePlayer('A').catch(() => {}).finally(() => {
      this._ytWarming = false;
    });
  }

  async playTrackImmediately(track, { forceFull = false, cueNextTrack = null } = {}) {
    const needsWebAudio = Boolean(track?.blob);
    if (needsWebAudio) {
      this.ensureContext();
    } else if (IS_IOS && this.ctx && this.ctx.state === 'running') {
      // Release iOS/CarPlay audio route when playing YouTube or native HTMLAudio streams
      this.ctx.suspend().catch(() => {});
    }
    this._cancelPendingTransition();

    const activeDeck = this.decks[this.activeDeckId];
    const otherId = this.activeDeckId === 'A' ? 'B' : 'A';
    const otherDeck = this.decks[otherId];

    // Instant 0ms optimistic UI feedback before network buffering starts
    activeDeck.track = track;
    activeDeck.duration = track.duration || 180;
    activeDeck.pausedAt = this._computeStartOffset(track, forceFull);
    activeDeck.isPlaying = true;
    this._emitState();

    this._stopDeckSource(otherDeck);
    this._resetDeckFilters(activeDeck);
    this._resetDeckFilters(otherDeck);

    await this._prepareDeckTrack(activeDeck, track);
    if (forceFull) activeDeck.playFullOverride = true;

    if (this.ctx && activeDeck.channelGain && otherDeck.channelGain) {
      activeDeck.channelGain.gain.setValueAtTime(1, this.ctx.currentTime);
      otherDeck.channelGain.gain.setValueAtTime(0, this.ctx.currentTime);
    }
    this.crossfader = this.activeDeckId === 'A' ? 0 : 100;

    const offset = this._computeStartOffset(track, forceFull);
    this._startDeckPlayback(activeDeck, offset, Math.round(this.settings.masterVolume * 100));

    // Avoid background preloading a second media element on iOS/CarPlay so focus stays steady
    if (cueNextTrack && !IS_IOS) {
      this.cueNextTrack(cueNextTrack).catch(() => {});
    }

    this._startMonitor();
    this._emitState();
  }

  async cueNextTrack(track) {
    if (!track || IS_IOS) return;
    if (track.blob) this.ensureContext();
    const standbyId = this.activeDeckId === 'A' ? 'B' : 'A';
    const standbyDeck = this.decks[standbyId];
    if (this.isTransitioning) return;
    if (standbyDeck.track?.id === track.id && (standbyDeck.buffer || standbyDeck.htmlAudio || standbyDeck.ytVideoId)) return;
    try {
      await this._prepareDeckTrack(standbyDeck, track);
      this._emitState();
    } catch (err) {
      this.onError?.(`Failed to load "${track.title}": ${err.message}`);
    }
  }

  togglePlayPause() {
    const active = this.decks[this.activeDeckId];
    if (!active || !active.track) return false;
    if (active.buffer || active.track.blob) this.ensureContext();

    if (active.isPlaying) {
      const pos = this.getDeckTime(active);
      this._cancelPendingTransition();
      this._stopDeckSource(active);
      active.pausedAt = pos;
      this._emitState();
      return false;
    } else {
      const pos = active.pausedAt >= (active.duration - 1)
        ? this._computeStartOffset(active.track)
        : active.pausedAt;
      this._resetDeckFilters(active);
      if (this.ctx && active.channelGain) {
        active.channelGain.gain.setValueAtTime(1, this.ctx.currentTime);
      }
      this._startDeckPlayback(active, pos, Math.round(this.settings.masterVolume * 100));
      this._startMonitor();
      this._emitState();
      return true;
    }
  }

  seekActiveDeck(seconds) {
    const active = this.decks[this.activeDeckId];
    if (!active || !active.track) return;
    if (this.isTransitioning) {
      this._cancelPendingTransition();
    }
    const dur = active.duration || active.track.duration || 180;
    const clamped = Math.max(0, Math.min(Math.max(0, dur - 0.5), seconds));
    active.transitionTriggered = false;

    // If user manually skips past the Auto-DJ hook window, stay in the song instead of auto-skipping immediately
    const hookMixOut = this.getDeckMixOutTime(active);
    if (this.settings.playMode === 'hook' && !active.playFullOverride && hookMixOut > 0 && clamped >= hookMixOut - 2) {
      active.playFullOverride = true;
    }

    active.seekTargetSec = clamped;
    active.seekLockUntil = performance.now() + 1800;
    active.pausedAt = clamped;

    if (active.track.sourceType === 'youtube') {
      const yt = this.ytPlayers[active.id];
      active.ytCurrentTime = clamped;
      if (yt && this.ytReady[active.id]) {
        yt.seekTo(clamped, true);
        if (active.isPlaying) yt.playVideo?.();
        else yt.pauseVideo?.();
      }
      this._emitState();
      return;
    }

    if (active.htmlAudio) {
      active.htmlAudio.currentTime = clamped;
      if (active.isPlaying) {
        active.htmlAudio.play().catch((err) => this.onError?.(err.message));
      }
      this._emitState();
      return;
    }

    if (active.isPlaying) {
      this._startDeckPlayback(active, clamped);
    }
    this._emitState();
  }

  togglePlayFullCurrent() {
    const active = this.decks[this.activeDeckId];
    if (!active || !active.track) return false;
    active.playFullOverride = !active.playFullOverride;
    active.transitionTriggered = false;
    this._emitState();
    return active.playFullOverride;
  }

  setManualCrossfader(val0to100) {
    this.crossfader = Math.max(0, Math.min(100, val0to100));
    if (!this.ctx || this.isTransitioning) return;
    const t = this.crossfader / 100;
    const gainA = Math.cos(t * Math.PI * 0.5);
    const gainB = Math.sin(t * Math.PI * 0.5);
    const now = this.ctx.currentTime;
    this.decks.A?.channelGain?.gain.setTargetAtTime(gainA, now, 0.02);
    this.decks.B?.channelGain?.gain.setTargetAtTime(gainB, now, 0.02);
    if (this.decks.A?.track?.sourceType === 'youtube' && this.ytReady.A) {
      this.ytPlayers.A?.setVolume(Math.round(gainA * this.settings.masterVolume * 100));
    }
    if (this.decks.B?.track?.sourceType === 'youtube' && this.ytReady.B) {
      this.ytPlayers.B?.setVolume(Math.round(gainB * this.settings.masterVolume * 100));
    }
  }

  async triggerMixNext(overrideDurationSec = null) {
    if (this.isTransitioning) return;

    const outDeck = this.decks[this.activeDeckId];
    const inId = this.activeDeckId === 'A' ? 'B' : 'A';
    const inDeck = this.decks[inId];

    let nextTrack = inDeck.track;
    if (!nextTrack) {
      nextTrack = this.onNeedNextTrack?.(outDeck?.track?.id);
      if (!nextTrack) return;
      await this._prepareDeckTrack(inDeck, nextTrack);
    } else if (!inDeck.buffer && !inDeck.htmlAudio && !inDeck.ytVideoId) {
      await this._prepareDeckTrack(inDeck, nextTrack);
    }

    if (outDeck?.buffer || inDeck?.buffer) {
      this.ensureContext();
    }

    const style = this.settings.transitionStyle;
    const fadeDur = (IS_IOS && inDeck.track?.sourceType === 'youtube')
      ? 0.2
      : (style === 'hard-cut' ? 0.15 : Math.max(0.6, overrideDurationSec ?? this.settings.crossfadeSec));

    this.isTransitioning = true;
    outDeck.transitionTriggered = true;

    this._resetDeckFilters(inDeck);
    if (this.ctx && inDeck.channelGain) {
      inDeck.channelGain.gain.setValueAtTime(0, this.ctx.currentTime);
    }

    const startOffset = this._computeStartOffset(inDeck.track);
    this._startDeckPlayback(inDeck, startOffset, 0);

    this._applyTransitionAutomation(outDeck, inDeck, style, fadeDur);

    const startCf = this.crossfader;
    const endCf = inId === 'B' ? 100 : 0;
    const startTime = performance.now();
    const animStep = () => {
      if (!this.isTransitioning) return;
      const p = Math.min(1, (performance.now() - startTime) / (fadeDur * 1000));
      this.crossfader = Math.round(startCf + (endCf - startCf) * p);
      if (p < 1) requestAnimationFrame(animStep);
    };
    requestAnimationFrame(animStep);

    this._emitState();

    this.transitionTimer = setTimeout(() => {
      this._finishTransition(outDeck, inDeck);
    }, fadeDur * 1000 + 80);
  }

  _applyTransitionAutomation(outDeck, inDeck, style, dur) {
    // Volume ramp for YouTube or streaming HTMLAudio decks
    if (
      outDeck.track?.sourceType === 'youtube' ||
      inDeck.track?.sourceType === 'youtube' ||
      outDeck.htmlAudio ||
      inDeck.htmlAudio
    ) {
      if (this.ytFadeInterval) clearInterval(this.ytFadeInterval);
      const startMs = performance.now();
      const totalMs = Math.max(120, dur * 1000);
      this.ytFadeInterval = setInterval(() => {
        const p = Math.min(1, (performance.now() - startMs) / totalMs);
        const outGain = style === 'hard-cut' ? (p < 0.5 ? 1 : 0) : Math.cos(p * Math.PI * 0.5);
        const inGain = style === 'hard-cut' ? (p < 0.5 ? 0 : 1) : Math.sin(p * Math.PI * 0.5);
        const master = this.settings.masterVolume ?? 0.9;

        if (outDeck.track?.sourceType === 'youtube' && this.ytReady[outDeck.id]) {
          this.ytPlayers[outDeck.id]?.setVolume(Math.round(outGain * master * 100));
        }
        if (inDeck.track?.sourceType === 'youtube' && this.ytReady[inDeck.id]) {
          this.ytPlayers[inDeck.id]?.setVolume(Math.round(inGain * master * 100));
        }
        if (outDeck.htmlAudio) outDeck.htmlAudio.volume = Math.max(0, outGain * master);
        if (inDeck.htmlAudio) inDeck.htmlAudio.volume = Math.min(1, inGain * master);

        if (p >= 1) {
          clearInterval(this.ytFadeInterval);
          this.ytFadeInterval = null;
        }
      }, 45);
    }

    if (!this.ctx || !outDeck.channelGain || !inDeck.channelGain) return;
    const now = this.ctx.currentTime;
    const outG = outDeck.channelGain.gain;
    const inG = inDeck.channelGain.gain;

    outG.cancelScheduledValues(now);
    inG.cancelScheduledValues(now);
    outG.setValueAtTime(outG.value, now);
    inG.setValueAtTime(0, now);

    if (style === 'hard-cut') {
      outG.linearRampToValueAtTime(0, now + dur);
      inG.linearRampToValueAtTime(1, now + dur);
      return;
    }

    if (style === 'bass-swap') {
      const mid = now + dur * 0.5;
      inDeck.lowEQ.gain.setValueAtTime(-24, now);
      inDeck.lowEQ.gain.setValueAtTime(-24, mid - 0.08);
      inDeck.lowEQ.gain.linearRampToValueAtTime(0, mid + 0.15);

      outDeck.lowEQ.gain.setValueAtTime(0, now);
      outDeck.lowEQ.gain.setValueAtTime(0, mid - 0.08);
      outDeck.lowEQ.gain.linearRampToValueAtTime(-24, mid + 0.15);

      inG.linearRampToValueAtTime(0.85, mid);
      inG.linearRampToValueAtTime(1.0, now + dur);
      outG.linearRampToValueAtTime(0.75, mid);
      outG.linearRampToValueAtTime(0, now + dur);
      return;
    }

    if (style === 'filter-sweep') {
      outDeck.fxFilter.type = 'highpass';
      outDeck.fxFilter.frequency.setValueAtTime(25, now);
      outDeck.fxFilter.frequency.exponentialRampToValueAtTime(3400, now + dur);

      inDeck.fxFilter.type = 'lowpass';
      inDeck.fxFilter.frequency.setValueAtTime(320, now);
      inDeck.fxFilter.frequency.exponentialRampToValueAtTime(19500, now + dur);

      outG.linearRampToValueAtTime(0, now + dur);
      inG.linearRampToValueAtTime(1, now + dur);
      return;
    }

    if (style === 'echo-drop') {
      outDeck.delayWet.gain.setValueAtTime(0, now);
      outDeck.delayWet.gain.linearRampToValueAtTime(0.52, now + dur * 0.45);
      outDeck.delayWet.gain.linearRampToValueAtTime(0, now + dur);

      outG.linearRampToValueAtTime(0, now + dur * 0.65);
      inG.setValueAtTime(0, now + dur * 0.3);
      inG.linearRampToValueAtTime(1, now + dur);
      return;
    }

    const curveLen = 32;
    const outCurve = new Float32Array(curveLen);
    const inCurve = new Float32Array(curveLen);
    for (let i = 0; i < curveLen; i++) {
      const x = i / (curveLen - 1);
      outCurve[i] = Math.cos(x * Math.PI * 0.5);
      inCurve[i] = Math.sin(x * Math.PI * 0.5);
    }
    outG.setValueCurveAtTime(outCurve, now, dur);
    inG.setValueCurveAtTime(inCurve, now, dur);
  }

  _finishTransition(outDeck, inDeck) {
    this.isTransitioning = false;
    this.transitionTimer = null;
    if (this.ytFadeInterval) {
      clearInterval(this.ytFadeInterval);
      this.ytFadeInterval = null;
    }
    this._stopDeckSource(outDeck);
    this._resetDeckFilters(outDeck);
    if (this.ctx && outDeck.channelGain && inDeck.channelGain) {
      outDeck.channelGain.gain.setValueAtTime(0, this.ctx.currentTime);
      this._resetDeckFilters(inDeck);
      inDeck.channelGain.gain.setValueAtTime(1, this.ctx.currentTime);
    }

    if (inDeck.track?.sourceType === 'youtube' && this.ytReady[inDeck.id]) {
      this.ytPlayers[inDeck.id]?.setVolume(Math.round((this.settings.masterVolume ?? 0.9) * 100));
    }
    if (inDeck.htmlAudio) {
      try { inDeck.htmlAudio.volume = this.settings.masterVolume ?? 0.9; } catch (_) {}
    }

    this.activeDeckId = inDeck.id;
    this.crossfader = inDeck.id === 'A' ? 0 : 100;

    const upcoming = this.onNeedNextTrack?.(inDeck.track?.id, true);
    if (upcoming && !IS_IOS) {
      this.cueNextTrack(upcoming).catch(() => {});
    }
    this._emitState();
  }

  _cancelPendingTransition() {
    if (this.transitionTimer) {
      clearTimeout(this.transitionTimer);
      this.transitionTimer = null;
    }
    if (this.ytFadeInterval) {
      clearInterval(this.ytFadeInterval);
      this.ytFadeInterval = null;
    }
    this.isTransitioning = false;
  }

  _startMonitor() {
    if (this.monitorInterval) return;
    this.monitorInterval = setInterval(() => {
      const active = this.decks[this.activeDeckId];
      if ((!active || !active.isPlaying) && !this.isTransitioning) {
        clearInterval(this.monitorInterval);
        this.monitorInterval = null;
        return;
      }
      if (active && active.isPlaying && !this.isTransitioning) {
        const cur = this.getDeckTime(active);
        const mixOut = this.getDeckMixOutTime(active);
        if (mixOut > 0 && cur >= mixOut && !active.transitionTriggered) {
          this.triggerMixNext();
        }
      }
      this._emitState();
    }, 250);
  }

  getAnalyserData(freqArray, timeArray) {
    if (this.analyser) {
      if (freqArray) this.analyser.getByteFrequencyData(freqArray);
      if (timeArray) this.analyser.getByteTimeDomainData(timeArray);
      let maxVal = 0;
      for (let i = 0; i < (freqArray?.length || 0); i++) {
        if (freqArray[i] > maxVal) maxVal = freqArray[i];
      }
      if (maxVal > 2) return true;
    }

    // Synthesize BPM-locked beat animation when playing YouTube or streaming HTMLAudio decks
    const active = this.decks[this.activeDeckId];
    if (active?.isPlaying && (active?.track?.sourceType === 'youtube' || active?.htmlAudio)) {
      const bpm = active.track.bpm || 122;
      const t = performance.now() / 1000;
      const beatPhase = (t * (bpm / 60)) % 1;
      const kick = Math.pow(Math.max(0, 1 - beatPhase * 2.2), 2);
      const energyBoost = active.track.energy === 'banger' ? 1.0 : active.track.energy === 'peak' ? 0.85 : 0.68;

      if (freqArray) {
        for (let i = 0; i < freqArray.length; i++) {
          const band = i / freqArray.length;
          const bassEnv = band < 0.2 ? kick * 225 : 0;
          const midWave = Math.abs(Math.sin(t * 7 + i * 0.35)) * 135 * (1 - band * 0.65);
          freqArray[i] = Math.min(255, Math.round((bassEnv + midWave) * energyBoost));
        }
      }
      if (timeArray) {
        for (let i = 0; i < timeArray.length; i++) {
          const wave = Math.sin(t * 18 + i * 0.25) * (0.25 + kick * 0.45) * energyBoost;
          timeArray[i] = Math.max(0, Math.min(255, Math.round(128 + wave * 110)));
        }
      }
      return true;
    }

    return false;
  }

  getSnapshot() {
    const active = this.decks[this.activeDeckId];
    const standbyId = this.activeDeckId === 'A' ? 'B' : 'A';
    const standby = this.decks[standbyId];
    const activeTime = this.getDeckTime(active);
    const mixOutAt = this.getDeckMixOutTime(active);

    return {
      activeDeckId: this.activeDeckId,
      isTransitioning: this.isTransitioning,
      crossfader: this.crossfader,
      activeTime,
      mixOutAt,
      secondsToMix: active?.isPlaying && mixOutAt > 0 ? Math.max(0, mixOutAt - activeTime) : null,
      deckA: this._deckSummary(this.decks.A),
      deckB: this._deckSummary(this.decks.B),
      activeTrack: active?.track || null,
      standbyTrack: standby?.track || null,
    };
  }

  _deckSummary(deck) {
    if (!deck) return { track: null, isPlaying: false, time: 0, duration: 0, playFullOverride: false };
    return {
      track: deck.track,
      isPlaying: deck.isPlaying,
      time: this.getDeckTime(deck),
      duration: deck.duration || deck.track?.duration || 0,
      playFullOverride: deck.playFullOverride,
    };
  }

  _emitState() {
    this.onStateChange?.(this.getSnapshot());
  }
}
