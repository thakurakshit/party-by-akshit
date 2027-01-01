import {
  DEFAULT_SETTINGS,
  getAllTracks,
  saveTrack,
  deleteTrackById,
  getAllCrates,
  saveCrate,
  deleteCrateById,
  getSettings,
  saveSettings,
  clearAllStores,
  getMeta,
  setMeta,
} from './storage.js';
import {
  decodeAudioBlob,
  analyzeAudioBuffer,
  parseFilenameMeta,
} from './analyzer.js';
import { PRESET_CRATES, ALL_PRESET_TRACKS } from './haryanviPresets.js';
import { AutoDJEngine } from './audioEngine.js';
import { ClubVisualizer, drawWaveformCanvas } from './visualizer.js';

const AUDIO_EXT_RE = /\.(mp3|wav|ogg|m4a|aac|flac|webm|opus)$/i;
const LOCKED_PARTY_NAME = 'PARTY BY AKSHIT';
const TOKEN_KEY = 'pba_auth_token';
const USER_KEY = 'pba_auth_user';

const state = {
  tracks: [],
  crates: [],
  settings: { ...DEFAULT_SETTINGS },
  currentUser: null,
  avatarDraft: '',
  authToken: localStorage.getItem(TOKEN_KEY) || '',
  authMode: 'login',
  ownerOnly: false,
  ownerKey: '',
  syncTimerId: null,
  manualQueueIds: [],
  historyIds: [],
  editingTrackId: null,
  atpTrack: null,
  pendingAddAfterCreate: false,
  selectedPlaylistEmoji: '🎵',
  editHookStart: 0,
  editHookEnd: 35,
  journeyStep: 0,
  lastSnapshot: null,
  lastServerUpdatedAt: 0,
  centerView: 'home',
  libFilter: 'all',
  homeFilter: 'all',
  lyrics: {
    open: false,
    trackKey: '',
    renderedKey: '',
    loading: false,
    synced: false,
    lines: [],
    plainLines: [],
    activeIdx: -1,
    requestId: 0,
  },
  transfer: {
    songs: [],
    platform: '',
    playlistCover: '',
    importing: false,
  },
};

let splashMinReadyAt = Date.now() + 450;
let splashHidden = false;
function hideStartupSplash() {
  if (splashHidden) return;
  const delay = Math.max(0, splashMinReadyAt - Date.now());
  const doHide = () => {
    if (splashHidden) return;
    splashHidden = true;
    const el = $('appSplashIntro');
    if (!el) return;
    el.classList.add('splash-done');
    setTimeout(() => el.remove(), 360);
  };
  if (delay === 0) doHide();
  else setTimeout(doHide, delay);
}

const $ = (id) => document.getElementById(id);

function skelSearchRowsHtml(count = 5) {
  const widths = [
    ['68%', '42%'],
    ['54%', '36%'],
    ['76%', '48%'],
    ['60%', '38%'],
    ['72%', '44%'],
  ];
  return Array.from({ length: count }, (_, i) => {
    const [w1, w2] = widths[i % widths.length];
    return `<div class="skel-search-row" aria-hidden="true"><div class="skel skel-thumb"></div><div class="skel-lines"><div class="skel skel-line-md" style="width:${w1};"></div><div class="skel skel-line-sm" style="width:${w2};"></div></div><div class="skel skel-pill"></div></div>`;
  }).join('');
}

function skelLyricsHtml() {
  const widths = ['74%', '52%', '86%', '64%', '78%', '46%', '68%'];
  return widths
    .map((w) => `<div class="skel skel-lyric-line" style="width:${w};" aria-hidden="true"></div>`)
    .join('');
}

function skelOwnerRowsHtml(count = 4) {
  const widths = ['58%', '46%', '64%', '52%'];
  return Array.from({ length: count }, (_, i) => {
    return `<div class="skel-owner-row" aria-hidden="true"><div class="skel-lines"><div class="skel skel-line-md" style="width:${widths[i % widths.length]};"></div><div class="skel skel-line-sm" style="width:42%;"></div></div><div class="skel skel-pill"></div></div>`;
  }).join('');
}

function renderHomeAndLibrarySkeletons() {
  if ($('homeQuickGrid')) {
    $('homeQuickGrid').innerHTML = Array.from({ length: 6 }, (_, i) => {
      const w = i % 2 === 0 ? '68%' : '56%';
      return `<div class="skel-quick-card" aria-hidden="true"><div class="skel skel-quick-thumb"></div><div class="skel skel-line-md" style="width:${w};"></div></div>`;
    }).join('');
  }
  if ($('homeDailyMixGrid')) {
    $('homeDailyMixGrid').innerHTML = Array.from({ length: 4 }, () => (
      '<div class="skel-mix-card" aria-hidden="true"><div class="skel skel-mix-cover"></div><div class="skel skel-line-md" style="width:72%;"></div><div class="skel skel-line-sm" style="width:48%;"></div></div>'
    )).join('');
  }
  if ($('homeJumpGrid')) {
    $('homeJumpGrid').innerHTML = Array.from({ length: 4 }, () => (
      '<div class="skel-mix-card" aria-hidden="true"><div class="skel skel-mix-cover"></div><div class="skel skel-line-md" style="width:66%;"></div><div class="skel skel-line-sm" style="width:44%;"></div></div>'
    )).join('');
  }
  if ($('cratesList')) {
    $('cratesList').innerHTML = Array.from({ length: 5 }, (_, i) => {
      const w = i % 2 === 0 ? '70%' : '58%';
      return `<div class="skel-crate-card" aria-hidden="true"><div class="skel skel-crate-cover"></div><div class="skel skel-line-md" style="width:${w}; align-self:end;"></div><div class="skel skel-line-sm" style="width:45%;"></div></div>`;
    }).join('');
  }
  if ($('trackListContainer')) {
    $('trackListContainer').innerHTML = skelSearchRowsHtml(6);
  }
}

const blockedRecoveryIds = new Set();
const presetById = new Map(ALL_PRESET_TRACKS.map((p) => [p.id, p]));
const KNOWN_BLOCKED_PRESET_VIDS = new Set([
  '1OAjeECW90E', 'obgMGM6I2rE', 'GjYemNgJWg0', 'cZSrWoBMSrg', 'Tnfs0MZsBBE',
  '702uU0t65og', 'II2EO3Nw4m0', 'NTHz9ephYTw', 'cWMxCE2HTag', 'jADTdg-o8i0',
  'vX2cDW8LUWk', 'mH_LFkWxpI0', 'fHI8X4OXluQ', 'JRfuAukYTKg', '34Na4j8AVgA',
  'oygrmJFKYZY', '_ovdm2yX4MA',
]);

async function refreshBlockedPresetsInState() {
  let repaired = false;
  for (const t of state.tracks) {
    if (t.sourceType === 'youtube' && KNOWN_BLOCKED_PRESET_VIDS.has(t.videoId)) {
      const preset = presetById.get(t.id);
      if (preset && preset.videoId && preset.videoId !== t.videoId) {
        t.videoId = preset.videoId;
        t.duration = preset.duration;
        t.thumbnail = preset.thumbnail;
        await saveTrack(t);
        repaired = true;
      }
    }
  }
  return repaired;
}

async function handleBlockedTrackPlayback(track, errorCode) {
  if (!track || !track.videoId) {
    setTimeout(() => engine.triggerMixNext(0.5), 300);
    return;
  }

  // Try preset update or live embed-verified replacement once per track ID
  if (!blockedRecoveryIds.has(track.id)) {
    blockedRecoveryIds.add(track.id);
    showToast(`Finding playable version of "${track.title}"...`);
    try {
      const q = `${track.title} ${track.artist && track.artist !== 'YouTube' ? track.artist : ''}`.trim();
      const res = await fetch(
        `/api/find-embed?q=${encodeURIComponent(q)}&exclude=${encodeURIComponent(track.videoId)}`,
        { headers: authHeaders() }
      );
      const data = await res.json();
      if (res.ok && data?.item?.videoId) {
        track.videoId = data.item.videoId;
        track.thumbnail = data.item.thumbnail || `https://i.ytimg.com/vi/${data.item.videoId}/hqdefault.jpg`;
        if (data.item.duration) track.duration = data.item.duration;

        const saved = state.tracks.find((x) => x.id === track.id);
        if (saved) {
          saved.videoId = track.videoId;
          saved.thumbnail = track.thumbnail;
          saved.duration = track.duration;
          await saveTrack(saved);
          pushSharedState();
          renderAll();
        }
        await engine.playTrackImmediately(track, { cueNextTrack: pickNextTrack(track.id, false) });
        return;
      }
    } catch (_) {}
  }

  showToast(`"${track.title}" blocked embed playback (code ${errorCode}) — skipping!`);
  setTimeout(() => engine.triggerMixNext(0.5), 300);
}

const engine = new AutoDJEngine({
  onStateChange: (snap) => {
    state.lastSnapshot = snap;
    renderDeckSnapshot(snap);
  },
  onNeedNextTrack: (excludeId, peekOnly = false) => pickNextTrack(excludeId, !peekOnly),
  onError: (msg) => showToast(msg),
  onTrackPlaybackBlocked: (track, errorCode) => handleBlockedTrackPlayback(track, errorCode),
  onTrackDurationUpdate: async (trackId, duration) => {
    const t = state.tracks.find((x) => x.id === trackId);
    if (t) {
      t.duration = Math.round(duration);
      await saveTrack(t);
      renderTrackList();
    }
  },
});

const clubViz = new ClubVisualizer($('clubVisualizerCanvas'), engine);

function setElHidden(target, hide) {
  const el = typeof target === 'string' ? $(target) : target;
  if (!el) return;
  if (hide) el.setAttribute('hidden', '');
  else el.removeAttribute('hidden');
}

function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const s = Math.floor(sec);
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${rem.toString().padStart(2, '0')}`;
}

function showToast(msg) {
  const stack = $('toastStack');
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  stack.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 200ms';
    setTimeout(() => el.remove(), 220);
  }, 3000);
}

function uid(prefix = 'trk') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function extractYouTubeId(input) {
  try {
    const u = new URL(input);
    if (u.hostname.includes('youtu.be')) return u.pathname.replace('/', '').slice(0, 11);
    if (u.searchParams.get('v')) return u.searchParams.get('v').slice(0, 11);
    const m = u.pathname.match(/\/(embed|shorts)\/([A-Za-z0-9_-]{11})/);
    if (m) return m[2];
  } catch (_) {}
  return null;
}

function buildYouTubeTrackObj({ videoId, title, artist, duration = 200, energy = 'peak', thumbnail = '' }) {
  const dur = Math.max(45, duration || 200);
  const hookStart = Math.min(Math.max(15, Math.round(dur * 0.18)), Math.max(15, dur - 45));
  const hookEnd = Math.min(dur, hookStart + 38);
  const peaks = Array.from({ length: 220 }, (_, i) => {
    const r = i / 220;
    const boost = r >= hookStart / dur && r <= hookEnd / dur ? 1.18 : 0.88;
    const val = 0.3 + 0.55 * Math.abs(Math.sin(i * 0.33 + videoId.charCodeAt(0)) * Math.cos(i * 0.17));
    return Number(Math.min(1, val * boost).toFixed(3));
  });

  const crateIds = state.settings.activeCrateId !== 'all'
    ? [state.settings.activeCrateId]
    : ['crate_haryanvi'];

  return {
    id: uid('yt'),
    title,
    artist: artist || 'Custom Song',
    duration: dur,
    bpm: energy === 'banger' ? 128 : energy === 'warmup' ? 112 : 122,
    energy,
    hookStart,
    hookEnd,
    customHook: false,
    playFullDefault: false,
    peaks,
    crateIds,
    sourceType: 'youtube',
    videoId,
    thumbnail: thumbnail || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    addedAt: Date.now(),
  };
}

function buildDirectAudioTrackObj({ saavnId = '', url, title, artist, duration = 200, energy = 'peak', thumbnail = '' }) {
  const dur = Math.max(45, duration || 200);
  const hookStart = Math.min(Math.max(15, Math.round(dur * 0.18)), Math.max(15, dur - 45));
  const hookEnd = Math.min(dur, hookStart + 38);
  const seed = (title || 'song').charCodeAt(0) || 65;
  const peaks = Array.from({ length: 220 }, (_, i) => {
    const r = i / 220;
    const boost = r >= hookStart / dur && r <= hookEnd / dur ? 1.18 : 0.88;
    const val = 0.3 + 0.55 * Math.abs(Math.sin(i * 0.33 + seed) * Math.cos(i * 0.17));
    return Number(Math.min(1, val * boost).toFixed(3));
  });

  const crateIds = state.settings.activeCrateId !== 'all'
    ? [state.settings.activeCrateId]
    : ['crate_haryanvi'];

  return {
    id: uid('saavn'),
    title,
    artist: artist || 'JioSaavn',
    duration: dur,
    bpm: energy === 'banger' ? 128 : energy === 'warmup' ? 112 : 122,
    energy,
    hookStart,
    hookEnd,
    customHook: false,
    playFullDefault: false,
    peaks,
    crateIds,
    sourceType: 'audio',
    streamSource: 'jiosaavn',
    saavnId,
    url,
    thumbnail,
    addedAt: Date.now(),
  };
}

// =========================================================
// Live Online Song Search
// =========================================================

function renderSongResultRows(listEl, items, onPlayed = null) {
  listEl.innerHTML = '';
  if (!items || items.length === 0) {
    listEl.innerHTML = '<div class="empty-state" style="padding:12px">No songs found. Try another name.</div>';
    return;
  }

  for (const item of items) {
    const row = document.createElement('div');
    row.className = 'sr-row';
    const srcTag = item.streamSource === 'jiosaavn'
      ? 'JioSaavn HD'
      : item.streamSource === 'ytmusic'
        ? 'YT Music'
        : (item.streamSource === 'youtube' ? 'YouTube' : '');
    const srcHtml = srcTag ? `<span class="sr-source-badge">${escapeHtml(srcTag)}</span>` : '';
    row.innerHTML = `
      <img class="sr-thumb" src="${escapeHtml(item.thumbnail)}" alt="" loading="lazy" />
      <div class="sr-info">
        <div class="sr-title">${escapeHtml(item.title)}</div>
        <div class="sr-meta">${escapeHtml(item.artist)} • ${escapeHtml(item.durationText)}${srcHtml}</div>
      </div>
      <div class="sr-actions">
        <button type="button" class="btn btn-primary btn-sm sr-play-btn" title="Play now">▶</button>
        <button type="button" class="btn btn-ghost btn-sm sr-pl-btn" title="Add to a Playlist">+ Playlist</button>
      </div>
    `;

    const getOrCreateTransientTrack = () => {
      const existing = item.url
        ? state.tracks.find((t) => (item.saavnId && t.saavnId === item.saavnId) || t.url === item.url)
        : state.tracks.find((t) => t.videoId === item.videoId);
      if (existing) return existing;
      const guessEnergy = /dj|remix|banger|bass|badnam|bandana|khatole/i.test(item.title) ? 'banger' : 'peak';
      const track = item.url
        ? buildDirectAudioTrackObj({
            saavnId: item.saavnId || '',
            url: item.url,
            title: item.title,
            artist: item.artist,
            duration: item.duration,
            energy: guessEnergy,
            thumbnail: item.thumbnail,
          })
        : buildYouTubeTrackObj({
            videoId: item.videoId,
            title: item.title,
            artist: item.artist,
            duration: item.duration,
            energy: guessEnergy,
            thumbnail: item.thumbnail,
          });
      track.crateIds = [];
      return track;
    };

    const playChosen = async () => {
      const track = getOrCreateTransientTrack();
      await startOrPlayTrack(track);
      onPlayed?.();
    };

    row.onclick = playChosen;
    row.querySelector('.sr-play-btn').onclick = async (e) => {
      e.stopPropagation();
      await playChosen();
    };
    row.querySelector('.sr-pl-btn').onclick = (e) => {
      e.stopPropagation();
      openAddToPlaylistModal(getOrCreateTransientTrack());
    };

    listEl.appendChild(row);
  }
}

let activeSearchAbort = null;
let activeSuggestAbort = null;
let typeaheadSuggestTimer = null;
let typeaheadSearchTimer = null;

function renderTypeaheadChips(chipsEl, queries, onPickQuery) {
  if (!chipsEl) return;
  if (!queries || !queries.length) {
    chipsEl.hidden = true;
    chipsEl.innerHTML = '';
    return;
  }
  chipsEl.innerHTML = '';
  for (const text of queries.slice(0, 6)) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'suggest-chip';
    btn.textContent = text;
    btn.onclick = () => onPickQuery(text);
    chipsEl.appendChild(btn);
  }
  chipsEl.hidden = false;
}

async function runLiveTypeaheadSuggest(query, { inlineMode = false } = {}) {
  const q = query.trim();
  const chipsEl = inlineMode ? $('mobSuggestChips') : $('deskSuggestChips');
  if (!q) {
    renderTypeaheadChips(chipsEl, [], () => {});
    return;
  }
  if (chipsEl && q.length >= 2 && chipsEl.hidden) {
    chipsEl.innerHTML = '<div class="skel skel-chip" aria-hidden="true"></div><div class="skel skel-chip" aria-hidden="true"></div><div class="skel skel-chip" aria-hidden="true"></div>';
    chipsEl.hidden = false;
  }
  if (activeSuggestAbort) activeSuggestAbort.abort();
  activeSuggestAbort = new AbortController();
  const source = state.settings.streamSource || 'jiosaavn';
  try {
    const res = await fetch(`/api/suggest?q=${encodeURIComponent(q)}&source=${encodeURIComponent(source)}`, {
      headers: authHeaders(),
      signal: activeSuggestAbort.signal,
    });
    if (!res.ok) return;
    const data = await res.json();
    const curInput = (inlineMode ? $('mobSearchInput')?.value : $('onlineSearchInput')?.value) || '';
    if (curInput.trim().toLowerCase() !== q.toLowerCase()) return;
    renderTypeaheadChips(chipsEl, data.queries || [], (picked) => {
      if (inlineMode) $('mobSearchInput').value = picked;
      else $('onlineSearchInput').value = picked;
      runOnlineSongSearch(picked, { inlineMode });
    });
  } catch (_) {}
}

async function runOnlineSongSearch(query, { inlineMode = false } = {}) {
  const q = query.trim();
  if (!q) return;

  if (activeSearchAbort) activeSearchAbort.abort();
  activeSearchAbort = new AbortController();
  const { signal } = activeSearchAbort;

  const list = inlineMode ? $('mobSearchResultsList') : $('searchResultsList');
  const label = inlineMode ? $('mobSearchStatusLabel') : $('srStatusLabel');
  if (inlineMode) {
    if ($('mobSearchInput').value.trim() !== q) $('mobSearchInput').value = q;
    $('mobSearchResultsWrap').hidden = false;
  } else {
    $('searchResultsDrawer').hidden = false;
  }

  // Show instant 0ms local library matches immediately while live cloud search loads
  const qLow = q.toLowerCase();
  const localHits = state.tracks
    .filter((t) => (t.title || '').toLowerCase().includes(qLow) || (t.artist || '').toLowerCase().includes(qLow))
    .slice(0, 4)
    .map((t) => ({
      videoId: t.videoId || t.id,
      saavnId: t.saavnId || '',
      url: t.url || '',
      title: t.title,
      artist: t.artist,
      duration: t.duration || 180,
      durationText: formatTime(t.duration || 180),
      thumbnail: t.thumbnail || '',
      streamSource: t.streamSource || (t.sourceType === 'audio' ? 'jiosaavn' : 'youtube'),
    }));

  const source = state.settings.streamSource || 'jiosaavn';
  const sourceName = source === 'jiosaavn'
    ? 'JioSaavn HD'
    : source === 'ytmusic'
      ? 'YouTube Music'
      : source === 'all'
        ? 'All Sources'
        : 'YouTube';
  label.textContent = `Searching ${sourceName} "${q}"...`;
  if (localHits.length) {
    renderSongResultRows(list, localHits, () => {
      if (!inlineMode) $('searchResultsDrawer').hidden = true;
    });
    const skelWrap = document.createElement('div');
    skelWrap.className = 'skel-list-col skel-search-more';
    skelWrap.style.marginTop = '6px';
    skelWrap.innerHTML = skelSearchRowsHtml(3);
    list.appendChild(skelWrap);
  } else {
    list.innerHTML = skelSearchRowsHtml(5);
  }

  try {
    const res = await fetch(`/api/search?q=${encodeURIComponent(q)}&source=${encodeURIComponent(source)}`, { headers: authHeaders(), signal });
    const data = await res.json();
    const items = data.items || [];
    list.querySelectorAll('.skel-search-more').forEach((n) => n.remove());
    label.textContent = items.length ? `Results for "${q}"` : (localHits.length ? `Library matches for "${q}"` : `No songs found for "${q}"`);
    if (items.length || !localHits.length) {
      renderSongResultRows(list, items, () => {
        if (!inlineMode) $('searchResultsDrawer').hidden = true;
      });
    }
  } catch (err) {
    if (err.name === 'AbortError') return;
    list.querySelectorAll('.skel-search-more').forEach((n) => n.remove());
    if (!localHits.length) {
      label.textContent = 'Search error';
      list.innerHTML = `<div class="empty-state" style="padding:12px">${escapeHtml(err.message)}</div>`;
    }
  }
}

// =========================================================
// Track Filtering, Crates & Smart Queue
// =========================================================

function getFilteredLibraryTracks() {
  const crateId = state.settings.activeCrateId;
  const list = state.tracks.filter((t) => {
    if (crateId && crateId !== 'all') {
      return (t.crateIds || []).includes(crateId);
    }
    return true;
  });
  if (crateId && crateId !== 'all') {
    const crate = state.crates.find((c) => c.id === crateId);
    if (Array.isArray(crate?.trackIds) && crate.trackIds.length > 0) {
      const orderMap = new Map(crate.trackIds.map((id, i) => [id, i]));
      list.sort((a, b) => {
        const ia = orderMap.has(a.id) ? orderMap.get(a.id) : Number.MAX_SAFE_INTEGER;
        const ib = orderMap.has(b.id) ? orderMap.get(b.id) : Number.MAX_SAFE_INTEGER;
        return ia - ib;
      });
    }
  }
  return list;
}

function getCandidatePool(excludeId) {
  const crateId = state.settings.activeCrateId;
  const energy = state.settings.energyFilter;

  let pool = state.tracks.filter((t) => t.id !== excludeId);
  if (crateId && crateId !== 'all') {
    const inCrate = pool.filter((t) => (t.crateIds || []).includes(crateId));
    if (inCrate.length > 0) {
      pool = inCrate;
      const crate = state.crates.find((c) => c.id === crateId);
      if (Array.isArray(crate?.trackIds) && crate.trackIds.length > 0) {
        const orderMap = new Map(crate.trackIds.map((id, i) => [id, i]));
        pool.sort((a, b) => {
          const ia = orderMap.has(a.id) ? orderMap.get(a.id) : Number.MAX_SAFE_INTEGER;
          const ib = orderMap.has(b.id) ? orderMap.get(b.id) : Number.MAX_SAFE_INTEGER;
          return ia - ib;
        });
      }
    }
  }

  if (energy === 'journey') {
    const stages = ['warmup', 'peak', 'banger'];
    const targetEnergy = stages[Math.min(2, Math.floor(state.journeyStep / 2))];
    const stageMatches = pool.filter((t) => t.energy === targetEnergy);
    if (stageMatches.length > 0) pool = stageMatches;
  } else if (energy !== 'all') {
    const energyMatches = pool.filter((t) => t.energy === energy);
    if (energyMatches.length > 0) pool = energyMatches;
  }

  if (pool.length === 0) pool = state.tracks.filter((t) => t.id !== excludeId);
  if (pool.length === 0) return state.tracks;
  return pool;
}

function pickNextTrack(currentTrackId = null, consume = true) {
  while (state.manualQueueIds.length > 0) {
    const nextId = state.manualQueueIds[0];
    const found = state.tracks.find((t) => t.id === nextId);
    if (found) {
      if (consume) {
        state.manualQueueIds.shift();
        renderTrackList();
      }
      return found;
    }
    state.manualQueueIds.shift();
  }

  const pool = getCandidatePool(currentTrackId);
  if (pool.length === 0) return null;

  const recentSet = new Set(state.historyIds.slice(-Math.min(3, Math.floor(pool.length / 2))));
  let freshPool = pool.filter((t) => !recentSet.has(t.id));
  if (freshPool.length === 0) freshPool = pool;

  if (!state.settings.shuffle) {
    const idx = freshPool.findIndex((t) => t.id === currentTrackId);
    const chosen = freshPool[(idx + 1) % freshPool.length];
    if (consume && state.settings.energyFilter === 'journey') state.journeyStep++;
    return chosen;
  }

  const currentTrack = state.tracks.find((t) => t.id === currentTrackId);
  if (state.settings.bpmMatch && currentTrack?.bpm) {
    const scored = freshPool.map((t) => {
      const diff = Math.min(
        Math.abs((t.bpm || 120) - currentTrack.bpm),
        Math.abs((t.bpm || 120) * 2 - currentTrack.bpm),
        Math.abs((t.bpm || 120) - currentTrack.bpm * 2)
      );
      return { track: t, diff };
    }).sort((a, b) => a.diff - b.diff);
    const topSlice = scored.slice(0, Math.min(3, scored.length));
    const pick = topSlice[Math.floor(Math.random() * topSlice.length)].track;
    if (consume && state.settings.energyFilter === 'journey') state.journeyStep++;
    return pick;
  }

  const chosen = freshPool[Math.floor(Math.random() * freshPool.length)];
  if (consume && state.settings.energyFilter === 'journey') state.journeyStep++;
  return chosen;
}

function getPreviewUpNextList() {
  const activeId = state.lastSnapshot?.activeTrack?.id || null;
  const standby = state.lastSnapshot?.standbyTrack || null;
  const result = [];

  if (standby && standby.id !== activeId) {
    result.push({ track: standby, reason: 'NEXT' });
  }
  for (const id of state.manualQueueIds) {
    const t = state.tracks.find((x) => x.id === id);
    if (t && t.id !== standby?.id) result.push({ track: t, reason: 'QUEUED' });
  }
  if (result.length < 5 && state.tracks.length > 1) {
    const used = new Set([activeId, ...result.map((r) => r.track.id)]);
    const extras = getCandidatePool(activeId).filter((t) => !used.has(t.id)).slice(0, 6 - result.length);
    for (const t of extras) result.push({ track: t, reason: 'AUTO-DJ' });
  }
  return result;
}

// =========================================================
// Playback Actions
// =========================================================

function updatePlayingRowHighlight(activeId) {
  document.querySelectorAll('#trackListContainer .track-row').forEach((r) => {
    r.classList.toggle('playing', Boolean(activeId && r.dataset.trackId === activeId));
  });
}

async function startOrPlayTrack(track, { forceFull = false } = {}) {
  if (!track) {
    showToast('Add a song first!');
    return;
  }
  const prevId = state.lastSnapshot?.activeTrack?.id;
  if (prevId && prevId !== track.id) state.historyIds.push(prevId);
  const activeCrateId = state.settings.activeCrateId;
  if (activeCrateId && activeCrateId !== 'all' && (track.crateIds || []).includes(activeCrateId)) {
    touchCrateLastUsed(activeCrateId, true).then(() => {
      renderCrates();
      renderHomeDashboard();
      pushSharedState();
    });
  }
  const nextUp = pickNextTrack(track.id, false);
  updatePlayingRowHighlight(track.id);
  await engine.playTrackImmediately(track, { forceFull, cueNextTrack: nextUp });
}

async function handlePlayPause() {
  const snap = state.lastSnapshot;
  if (snap?.activeTrack) {
    engine.togglePlayPause();
    return;
  }
  const pool = getFilteredLibraryTracks();
  await startOrPlayTrack(pool[0] || state.tracks[0]);
}

async function handlePreviousTrack() {
  const prevId = state.historyIds.pop();
  const prev = state.tracks.find((t) => t.id === prevId);
  if (prev) {
    updatePlayingRowHighlight(prev.id);
    await engine.playTrackImmediately(prev, { cueNextTrack: pickNextTrack(prev.id, false) });
  } else {
    engine.seekActiveDeck(0);
  }
}

async function handleHardSkip() {
  const currentId = state.lastSnapshot?.activeTrack?.id;
  const standby = state.lastSnapshot?.standbyTrack;
  const next = standby || pickNextTrack(currentId, true);
  if (!next) return;
  if (standby && state.manualQueueIds[0] === standby.id) state.manualQueueIds.shift();
  await startOrPlayTrack(next);
}

async function handleMixSkip() {
  const snap = state.lastSnapshot;
  if (!snap?.activeTrack) {
    await handlePlayPause();
    return;
  }
  if (state.tracks.length < 2) {
    showToast('Add at least 2 tracks to mix!');
    return;
  }
  if (!snap.standbyTrack) {
    const next = pickNextTrack(snap.activeTrack.id, true);
    if (next) await engine.cueNextTrack(next);
  } else if (state.manualQueueIds[0] === snap.standbyTrack.id) {
    state.manualQueueIds.shift();
  }
  state.historyIds.push(snap.activeTrack.id);
  await engine.triggerMixNext(Math.min(3.5, state.settings.crossfadeSec));
  renderTrackList();
}

// =========================================================
// File / URL Import & Presets
// =========================================================

async function ingestFiles(fileList) {
  const files = Array.from(fileList).filter((f) => f.type.startsWith('audio/') || AUDIO_EXT_RE.test(f.name));
  if (files.length === 0) return;

  showToast(`Adding ${files.length} audio file(s)...`);
  let added = 0;

  for (const file of files) {
    try {
      const audioBuf = await decodeAudioBlob(file);
      const analysis = analyzeAudioBuffer(audioBuf, state.settings.hookDuration);
      const { title, artist } = parseFilenameMeta(file.name);
      const crateIds = state.settings.activeCrateId !== 'all' ? [state.settings.activeCrateId] : [];

      const track = {
        id: uid('trk'),
        title,
        artist,
        duration: analysis.duration,
        bpm: analysis.bpm,
        energy: analysis.energy,
        hookStart: analysis.hookStart,
        hookEnd: analysis.hookEnd,
        customHook: false,
        playFullDefault: false,
        peaks: analysis.peaks,
        crateIds,
        sourceType: 'file',
        blob: file,
        addedAt: Date.now(),
      };
      await saveTrack(track);
      state.tracks.unshift(track);
      added++;
    } catch (_) {
      showToast(`Could not decode ${file.name}`);
    }
  }
  if (added > 0) {
    showToast(`Added ${added} song(s)`);
    renderAll();
  }
}

async function handleAddUrlSubmit(e) {
  e.preventDefault();
  const url = $('audioUrlInput').value.trim();
  let title = $('audioUrlTitle').value.trim();
  const energy = $('audioUrlEnergy').value;

  const ytId = extractYouTubeId(url);
  if (ytId) {
    let artist = 'Custom Song';
    if (!title) {
      try {
        const res = await fetch(`/api/resolve?url=${encodeURIComponent(url)}`, { headers: authHeaders() });
        const info = await res.json();
        title = info.title || 'YouTube Song';
        artist = info.author_name || artist;
      } catch (_) {
        title = 'YouTube Song';
      }
    }
    const track = buildYouTubeTrackObj({ videoId: ytId, title, artist, energy });
    await saveTrack(track);
    state.tracks.unshift(track);
    pushSharedState();
    $('addUrlForm').reset();
    $('addMusicModal').close();
    showToast(`Added "${track.title}"`);
    renderAll();
    return;
  }

  const track = {
    id: uid('url'),
    title: title || 'Custom Audio URL',
    artist: 'Stream URL',
    duration: 180,
    bpm: 122,
    energy,
    hookStart: 30,
    hookEnd: 65,
    customHook: false,
    playFullDefault: false,
    peaks: Array.from({ length: 160 }, (_, i) => Number((0.25 + 0.6 * Math.abs(Math.sin(i * 0.2))).toFixed(2))),
    crateIds: state.settings.activeCrateId !== 'all' ? [state.settings.activeCrateId] : [],
    sourceType: 'url',
    url,
    addedAt: Date.now(),
  };

  await saveTrack(track);
  state.tracks.unshift(track);
  $('addUrlForm').reset();
  $('addMusicModal').close();
  showToast(`Added "${track.title}"`);
  renderAll();
}

async function seedPresets(force = false) {
  const alreadySeeded = await getMeta('allGenresSeeded');
  if (alreadySeeded && state.tracks.length > 0 && !force) return;

  const oldDemoIds = ['demo_midnight_neon', 'demo_pulse_runner', 'demo_hyperdrive_drop', 'demo_velour_afro'];
  for (const oldId of oldDemoIds) {
    if (state.tracks.some((t) => t.id === oldId)) {
      await deleteTrackById(oldId);
      state.tracks = state.tracks.filter((t) => t.id !== oldId);
    }
  }

  for (const crate of PRESET_CRATES) {
    const existing = state.crates.find((c) => c.id === crate.id);
    if (!existing) {
      await saveCrate(crate);
      state.crates.push(crate);
    } else if (existing.name !== crate.name) {
      existing.name = crate.name;
      await saveCrate(existing);
    }
  }

  for (const preset of ALL_PRESET_TRACKS) {
    if (!state.tracks.some((t) => t.id === preset.id)) {
      await saveTrack(preset);
      state.tracks.push(preset);
    }
  }

  if (!state.settings.activeCrateId || state.settings.activeCrateId === 'crate_demos') {
    state.settings.activeCrateId = 'crate_haryanvi';
    await saveSettings(state.settings);
  }

  await setMeta('allGenresSeeded', true);
}

// =========================================================
// Spotify-Inspired Create Playlist & Add to Playlist
// =========================================================

function openCreatePlaylistModal(autoAddTrackAfter = false) {
  state.pendingAddAfterCreate = autoAddTrackAfter;
  state.selectedPlaylistEmoji = '🎵';
  $('newPlaylistNameInput').value = '';
  document.querySelectorAll('.emoji-opt').forEach((b) => {
    b.classList.toggle('active', b.dataset.emoji === '🎵');
  });
  $('createPlaylistModal').showModal();
  setTimeout(() => $('newPlaylistNameInput').focus(), 40);
}

function openAddToPlaylistModal(trackOrId) {
  const track = typeof trackOrId === 'string'
    ? state.tracks.find((t) => t.id === trackOrId)
    : trackOrId;
  if (!track) return;
  state.atpTrack = track;
  $('atpSongTitle').textContent = `${track.title} — ${track.artist}`;
  renderAddToPlaylistList();
  $('addToPlaylistModal').showModal();
}

function renderAddToPlaylistList() {
  const track = state.atpTrack;
  const list = $('atpPlaylistList');
  list.innerHTML = '';
  if (!track) return;

  for (const crate of getOrderedCrates()) {
    const isIn = (track.crateIds || []).includes(crate.id);
    const count = state.tracks.filter((t) => (t.crateIds || []).includes(crate.id)).length;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `atp-row ${isIn ? 'in-playlist' : ''}`;
    btn.innerHTML = `
      <span>${escapeHtml(crate.name)} <small style="color:var(--text-muted)">(${count})</small></span>
      <span class="atp-check">${isIn ? '✓' : ''}</span>
    `;
    btn.onclick = async () => {
      const set = new Set(track.crateIds || []);
      if (set.has(crate.id)) {
        set.delete(crate.id);
        showToast(`Removed from "${crate.name}"`);
      } else {
        set.add(crate.id);
        await touchCrateLastUsed(crate.id, true);
        showToast(`Saved to "${crate.name}"`);
      }
      track.crateIds = Array.from(set);
      if (!state.tracks.some((t) => t.id === track.id) && track.crateIds.length > 0) {
        state.tracks.unshift(track);
      }
      await saveTrack(track);
      pushSharedState();
      renderAddToPlaylistList();
      renderCrates();
      renderHomeDashboard();
      renderTrackList();
    };
    list.appendChild(btn);
  }
}

// =========================================================
// Track Editor Modal
// =========================================================

function openTrackEditor(trackId) {
  const track = state.tracks.find((t) => t.id === trackId);
  if (!track) return;
  state.editingTrackId = trackId;

  $('editTitleInput').value = track.title;
  $('editArtistInput').value = track.artist;
  $('editBpmInput').value = track.bpm || 122;
  $('editEnergySelect').value = track.energy || 'peak';
  $('editPlayFullDefault').checked = Boolean(track.playFullDefault);

  const dur = Math.max(20, track.duration || 180);
  state.editHookStart = track.hookStart || 0;
  state.editHookEnd = Math.min(dur, Math.max(state.editHookStart + 6, track.hookEnd || state.editHookStart + 35));

  $('editHookStartRange').max = dur;
  $('editHookEndRange').max = dur;
  $('editHookStartRange').value = state.editHookStart;
  $('editHookEndRange').value = state.editHookEnd;
  updateEditorHookUI();

  const crateBox = $('editCrateCheckboxes');
  crateBox.innerHTML = '';
  for (const c of state.crates) {
    if (c.id === 'crate_demos') continue;
    const lbl = document.createElement('label');
    lbl.className = 'toggle-chip';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = c.id;
    cb.checked = (track.crateIds || []).includes(c.id);
    lbl.appendChild(cb);
    lbl.appendChild(document.createTextNode(c.name));
    crateBox.appendChild(lbl);
  }

  $('trackEditorModal').showModal();
}

function updateEditorHookUI() {
  const track = state.tracks.find((t) => t.id === state.editingTrackId);
  if (!track) return;
  $('editHookStartLabel').textContent = formatTime(state.editHookStart);
  $('editHookEndLabel').textContent = formatTime(state.editHookEnd);
  drawWaveformCanvas($('editorWaveformCanvas'), track, {
    currentTime: state.editHookStart,
    hookStart: state.editHookStart,
    hookEnd: state.editHookEnd,
    showFullMode: false,
  });
}

async function saveTrackEdits() {
  const track = state.tracks.find((t) => t.id === state.editingTrackId);
  if (!track) return;

  track.title = $('editTitleInput').value.trim() || track.title;
  track.artist = $('editArtistInput').value.trim() || 'Custom';
  track.bpm = Number($('editBpmInput').value) || 122;
  track.energy = $('editEnergySelect').value;
  track.hookStart = state.editHookStart;
  track.hookEnd = state.editHookEnd;
  track.customHook = true;
  track.playFullDefault = $('editPlayFullDefault').checked;
  track.crateIds = Array.from($('editCrateCheckboxes').querySelectorAll('input:checked')).map((el) => el.value);

  await saveTrack(track);
  pushSharedState();
  $('trackEditorModal').close();
  showToast(`Saved "${track.title}"`);
  renderAll();
}

// =========================================================
// UI Rendering
// =========================================================

function applyThemeAndSettings() {
  const s = state.settings;
  document.body.setAttribute('data-theme', s.theme || 'cyber-neon');

  s.partyName = LOCKED_PARTY_NAME;
  $('partyTitleDisplay').textContent = LOCKED_PARTY_NAME;
  $('custVisualizerStyle').value = s.visualizerStyle || 'bars';
  $('energyFilterSelect').value = s.energyFilter || 'all';
  if ($('streamSourceSelect')) $('streamSourceSelect').value = s.streamSource || 'jiosaavn';
  document.querySelectorAll('.src-pill').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.source === (s.streamSource || 'jiosaavn'));
  });
  $('quickTransitionSelect').value = s.transitionStyle;
  $('quickCrossfadeRange').value = s.crossfadeSec;
  $('quickCrossfadeVal').textContent = `${s.crossfadeSec}s`;
  $('quickHookLenRange').value = s.hookDuration;
  $('quickHookLenVal').textContent = `${s.hookDuration}s`;
  $('bpmMatchToggle').checked = Boolean(s.bpmMatch);
  $('shuffleToggle').checked = Boolean(s.shuffle);
  $('bpShuffleBtn').classList.toggle('active', Boolean(s.shuffle));
  $('plShuffleBtn')?.classList.toggle('active', Boolean(s.shuffle));
  s.fullAutoContinue = true;
  const mv = s.masterVolume ?? 0.9;
  $('masterVolumeSlider').value = Math.round(mv * 100);
  $('masterVolumeSlider').style.setProperty('--vol-pct', `${Math.round(mv * 100)}%`);
  setElHidden('volOnIcon', mv <= 0);
  setElHidden('volOffIcon', mv > 0);

  document.querySelectorAll('.theme-swatch').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.theme === s.theme);
  });

  const isAuto = s.playMode === 'hook';
  $('modeHookBtn').classList.toggle('active', isAuto);
  $('modeFullBtn').classList.toggle('active', !isAuto);
  if ($('autoModeInfo')) $('autoModeInfo').hidden = !isAuto;
  $('mixSkipBtn').hidden = !isAuto;

  clubViz.setStyle(s.visualizerStyle);
  engine.updateSettings(s);
}

const PRESET_CRATE_IDS = new Set(['all', 'crate_haryanvi', 'crate_hindi', 'crate_punjabi', 'crate_english']);
const DAILY_MIX_COLORS = ['#00e5ff', '#f5c451', '#ff5470', '#ff78c8'];

function getCrateCoverHtml(crateId, tracksInCrate) {
  if (crateId === 'all') {
    return '<div class="lib-pl-liked-art">♥</div>';
  }
  const crate = state.crates.find((c) => c.id === crateId);
  if (crate?.cover) {
    return `<img class="lib-pl-single-img" src="${escapeHtml(crate.cover)}" alt="" loading="lazy" />`;
  }
  const thumbs = tracksInCrate.map((t) => t.thumbnail).filter(Boolean).slice(0, 4);
  if (thumbs.length >= 4) {
    return `<div class="lib-pl-collage">${thumbs.map((u) => `<img src="${escapeHtml(u)}" alt="" loading="lazy" />`).join('')}</div>`;
  }
  if (thumbs.length >= 1) {
    return `<img class="lib-pl-single-img" src="${escapeHtml(thumbs[0])}" alt="" loading="lazy" />`;
  }
  return '<span>🎵</span>';
}

function setCenterView(view) {
  const clean = (view === 'playlist' || view === 'search' || view === 'owner') ? view : 'home';
  state.centerView = clean;
  $('homeDashboardView').hidden = clean !== 'home';
  $('playlistDetailView').hidden = clean !== 'playlist';
  $('searchBrowseView').hidden = clean !== 'search';
  if ($('ownerDashboardView')) $('ownerDashboardView').hidden = clean !== 'owner';
  $('homeBtn').classList.toggle('active', clean === 'home');
  if ($('topbarOwnerBtn')) $('topbarOwnerBtn').classList.toggle('active', clean === 'owner');
  if (clean === 'owner' && state.currentUser?.role === 'owner') {
    loadOwnerAccounts();
  }
}

function renderSearchBrowsePage() {
  const thumbs = state.tracks.map((t) => t.thumbnail).filter(Boolean);
  const pickThumb = (i) => thumbs[i % Math.max(1, thumbs.length)] || '';

  const topCategories = [
    { label: 'Music', bg: 'linear-gradient(135deg, #d81b60, #9c144a)', query: 'Top Trending Hits' },
    { label: 'Haryanvi\nHits', bg: 'linear-gradient(135deg, #0d6e58, #084c3e)', query: 'Dhanda Nyoliwala Masoom Sharma' },
    { label: 'Punjabi\nBeats', bg: 'linear-gradient(135deg, #1d4ed8, #1e3a8a)', query: 'Karan Aujla Diljit Dosanjh' },
    { label: 'Hindi\nHits', bg: 'linear-gradient(135deg, #7e22ce, #581c87)', query: 'Trending Bollywood Party Songs' },
    { label: 'Party\nBangers', bg: 'linear-gradient(135deg, #15803d, #14532d)', query: 'Latest Club Remix Songs' },
    { label: 'Made\nFor You', bg: 'linear-gradient(135deg, #9333ea, #6b21a8)', crateId: 'crate_haryanvi' },
  ];

  const catGrid = $('searchTopCatGrid');
  catGrid.innerHTML = '';
  topCategories.forEach((cat, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sb-cat-tile';
    btn.style.background = cat.bg;
    const art = pickThumb(idx);
    btn.innerHTML = `
      <span class="sb-cat-title">${escapeHtml(cat.label).replace(/\n/g, '<br>')}</span>
      ${art ? `<img class="sb-tile-art" src="${escapeHtml(art)}" alt="" loading="lazy" />` : ''}
    `;
    btn.onclick = () => {
      if (cat.crateId) {
        setMobileTab('home');
        selectCrate(cat.crateId, true);
      } else {
        runOnlineSongSearch(cat.query, { inlineMode: true });
      }
    };
    catGrid.appendChild(btn);
  });

  const discoverVibes = [
    { tag: '#haryanvi', query: 'Dhanda Nyoliwala Russian Bandana' },
    { tag: '#punjabi pop', query: 'Karan Aujla Softly Tauba Tauba' },
    { tag: '#punjabi lofi', query: 'AP Dhillon Excuses Lofi' },
    { tag: '#bollywood', query: 'Arijit Singh Badtameez Dil' },
    { tag: '#club mix', query: 'Blinding Lights Avicii Levels' },
  ];

  const discRow = $('discoverVibeRow');
  discRow.innerHTML = '';
  discoverVibes.forEach((v, idx) => {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'sb-discover-card';
    const art = pickThumb(idx + 3);
    if (art) card.style.backgroundImage = `url(${art})`;
    card.innerHTML = `<div class="sb-discover-overlay">${escapeHtml(v.tag)}</div>`;
    card.onclick = () => runOnlineSongSearch(v.query, { inlineMode: true });
    discRow.appendChild(card);
  });

  const browseGenres = [
    { label: 'Upcoming\nHits', bg: 'linear-gradient(135deg, #0f766e, #115e59)', query: 'New Haryanvi Songs 2025' },
    { label: 'New\nReleases', bg: 'linear-gradient(135deg, #65a30d, #3f6212)', query: 'New Hindi Hit Songs' },
    { label: 'Haryanvi\nBangers', bg: 'linear-gradient(135deg, #be185d, #831843)', query: 'Masoom Sharma Hit Songs' },
    { label: 'Punjabi\nHip-Hop', bg: 'linear-gradient(135deg, #c2410c, #7c2d12)', query: 'Sidhu Moose Wala Karan Aujla' },
    { label: 'Bollywood\nRomance', bg: 'linear-gradient(135deg, #0369a1, #0c4a6e)', query: 'Arijit Singh Love Songs' },
    { label: 'Gym &\nBass', bg: 'linear-gradient(135deg, #4338ca, #312e81)', query: 'Workout Bass Songs Hindi Punjabi' },
  ];

  const browseGrid = $('browseGenreGrid');
  browseGrid.innerHTML = '';
  browseGenres.forEach((g, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sb-browse-tile';
    btn.style.background = g.bg;
    const art = pickThumb(idx + 6);
    btn.innerHTML = `
      <span class="sb-cat-title">${escapeHtml(g.label).replace(/\n/g, '<br>')}</span>
      ${art ? `<img class="sb-tile-art" src="${escapeHtml(art)}" alt="" loading="lazy" />` : ''}
    `;
    btn.onclick = () => runOnlineSongSearch(g.query, { inlineMode: true });
    browseGrid.appendChild(btn);
  });
}

function getOrderedCrates() {
  const visible = state.crates.filter((c) => c.id !== 'crate_demos');
  return visible
    .map((c, idx) => ({ c, idx }))
    .sort((a, b) => {
      const diff = (Number(b.c.lastUsedAt) || 0) - (Number(a.c.lastUsedAt) || 0);
      return diff !== 0 ? diff : a.idx - b.idx;
    })
    .map((x) => x.c);
}

async function touchCrateLastUsed(crateId, persist = true) {
  if (!crateId || crateId === 'all' || crateId === 'crate_demos') return;
  const crate = state.crates.find((c) => c.id === crateId);
  if (!crate) return;
  crate.lastUsedAt = Date.now();
  if (persist) {
    try {
      await saveCrate(crate);
    } catch (_) {}
  }
}

function renderCrates() {
  const container = $('cratesList');
  container.innerHTML = '';

  const renderCard = ({ id, name, tracksInCrate }) => {
    const isActive = state.centerView === 'playlist' && state.settings.activeCrateId === id;
    const card = document.createElement('button');
    card.className = `lib-pl-card ${isActive ? 'active' : ''}`;
    card.innerHTML = `
      <div class="lib-pl-cover">${getCrateCoverHtml(id, tracksInCrate)}</div>
      <div class="lib-pl-title">${escapeHtml(name)}</div>
      <div class="lib-pl-sub">Playlist • ${tracksInCrate.length} song${tracksInCrate.length === 1 ? '' : 's'}</div>
    `;
    card.onclick = () => selectCrate(id, true);
    container.appendChild(card);
  };

  if (state.libFilter !== 'custom') {
    renderCard({ id: 'all', name: 'Liked & All Mix', tracksInCrate: state.tracks });
  }

  for (const crate of getOrderedCrates()) {
    const isPreset = PRESET_CRATE_IDS.has(crate.id);
    if (state.libFilter === 'presets' && !isPreset) continue;
    if (state.libFilter === 'custom' && isPreset) continue;
    const tracksInCrate = state.tracks.filter((t) => (t.crateIds || []).includes(crate.id));
    renderCard({ id: crate.id, name: crate.name, tracksInCrate });
  }
}

function renderHomeDashboard() {
  const userName = state.currentUser?.displayName || state.currentUser?.username || 'You';
  $('madeForUserHeading').textContent = userName;

  document.querySelectorAll('#homeChipBar .home-chip').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.homechip === state.homeFilter);
  });

  // Top 2x4 Quick Grid (Most recently used Playlists + top tracks)
  const quickGrid = $('homeQuickGrid');
  quickGrid.innerHTML = '';
  const orderedCrates = getOrderedCrates();
  const quickCrates = orderedCrates.slice(0, 6);
  const quickEntries = [
    { kind: 'crate', id: 'all', label: 'Liked & All Mix', thumb: '', liked: true },
    ...quickCrates.map((c) => {
      const trs = state.tracks.filter((t) => (t.crateIds || []).includes(c.id));
      return { kind: 'crate', id: c.id, label: c.name, thumb: c.cover || trs[0]?.thumbnail || '' };
    }),
  ];
  for (const tr of state.tracks) {
    if (quickEntries.length >= 8) break;
    quickEntries.push({ kind: 'track', track: tr, label: tr.title, thumb: tr.thumbnail || '' });
  }

  for (const item of quickEntries.slice(0, 8)) {
    const card = document.createElement('button');
    card.className = 'hq-card';
    const thumbStyle = item.liked
      ? 'background: linear-gradient(135deg, #450af5, #c4efd9); color:#fff;'
      : (item.thumb ? `background-image:url(${escapeHtml(item.thumb)});` : '');
    const innerThumb = item.liked ? '♥' : (item.thumb ? '' : '🎵');
    card.innerHTML = `
      <div class="hq-thumb" style="${thumbStyle}">${innerThumb}</div>
      <span class="hq-name">${escapeHtml(item.label)}</span>
      <span class="sp-hover-play">▶</span>
    `;
    card.onclick = () => {
      if (item.kind === 'crate') selectCrate(item.id, true);
      else if (item.track) startOrPlayTrack(item.track);
    };
    quickGrid.appendChild(card);
  }

  // Made For <User> Daily Mixes (01..04)
  const dailyGrid = $('homeDailyMixGrid');
  dailyGrid.innerHTML = '';
  const visibleCrates = orderedCrates;
  const filterPoolCrates = state.homeFilter !== 'all'
    ? visibleCrates.filter((c) => c.id === state.homeFilter)
    : visibleCrates;

  filterPoolCrates.slice(0, 4).forEach((crate, idx) => {
    const trs = state.tracks.filter((t) => (t.crateIds || []).includes(crate.id));
    const lead = trs[0];
    const artists = Array.from(new Set(trs.map((t) => t.artist).filter(Boolean))).slice(0, 3).join(', ') || 'Auto-DJ Curated Mix';
    const color = DAILY_MIX_COLORS[idx % DAILY_MIX_COLORS.length];
    const numStr = String(idx + 1).padStart(2, '0');

    const card = document.createElement('button');
    card.className = 'mix-card';
    const coverImg = crate.cover || lead?.thumbnail || '';
    const bgStyle = coverImg ? `background-image:url(${escapeHtml(coverImg)});` : '';
    card.innerHTML = `
      <div class="mix-cover-wrap" style="${bgStyle}">
        <div class="mix-badge-strip">
          <span class="mix-badge-pill" style="background:${color};">Daily Mix</span>
          <span class="mix-badge-num">${numStr}</span>
        </div>
        <span class="sp-hover-play">▶</span>
      </div>
      <div class="mix-title">${escapeHtml(crate.name)}</div>
      <div class="mix-sub">${escapeHtml(artists)}</div>
    `;
    card.onclick = async () => {
      await selectCrate(crate.id, true);
      if (lead) startOrPlayTrack(lead);
    };
    dailyGrid.appendChild(card);
  });

  // Jump Back In (Song Cards)
  const jumpGrid = $('homeJumpGrid');
  jumpGrid.innerHTML = '';
  const songPool = state.homeFilter !== 'all'
    ? state.tracks.filter((t) => (t.crateIds || []).includes(state.homeFilter))
    : state.tracks;

  for (const track of songPool.slice(0, 8)) {
    const card = document.createElement('button');
    card.className = 'mix-card';
    const bgStyle = track.thumbnail ? `background-image:url(${escapeHtml(track.thumbnail)});` : '';
    card.innerHTML = `
      <div class="mix-cover-wrap" style="${bgStyle}">
        <span class="sp-hover-play">▶</span>
      </div>
      <div class="mix-title">${escapeHtml(track.title)}</div>
      <div class="mix-sub">${escapeHtml(track.artist)}</div>
    `;
    card.onclick = () => startOrPlayTrack(track);
    jumpGrid.appendChild(card);
  }
}

async function saveAndSyncSettings() {
  await saveSettings(state.settings);
  pushSharedState();
}

function setMobileTab(tab) {
  const clean = (tab === 'search' || tab === 'library') ? tab : 'home';
  document.body.dataset.mobTab = clean;
  document.body.classList.remove('mob-player-open');
  $('mobNavHome')?.classList.toggle('active', clean === 'home');
  $('mobNavSearch')?.classList.toggle('active', clean === 'search');
  $('mobNavLibrary')?.classList.toggle('active', clean === 'library');
}

async function selectCrate(crateId, openDetail = true) {
  state.settings.activeCrateId = crateId;
  state.plFilterQuery = '';
  if ($('plFilterInput')) {
    $('plFilterInput').value = '';
    $('plFilterInput').hidden = true;
  }
  if (openDetail) {
    await touchCrateLastUsed(crateId, true);
    setCenterView('playlist');
    if (document.body.dataset.mobTab === 'library') {
      setMobileTab('home');
    }
  }
  renderCrates();
  renderTrackList();
  renderHomeDashboard();
  applyThemeAndSettings();
  try {
    await saveAndSyncSettings();
  } catch (err) {
    console.warn('Could not persist settings', err);
  }
}

function formatPlaylistSummary(tracks) {
  const count = tracks.length;
  const totalSec = tracks.reduce((sum, t) => sum + (Number(t.duration) || 0), 0);
  const minsTotal = Math.round(totalSec / 60);
  const hrs = Math.floor(minsTotal / 60);
  const remMins = minsTotal % 60;
  let durText = '';
  if (totalSec > 0) {
    durText = hrs > 0
      ? `, ${hrs} hr ${remMins} min`
      : `, ${Math.max(1, minsTotal)} min`;
  }
  return `${count} ${count === 1 ? 'song' : 'songs'}${durText}`;
}

function renderTrackList() {
  const container = $('trackListContainer');
  const filteredLib = getFilteredLibraryTracks();

  const activeCrate = state.crates.find((c) => c.id === state.settings.activeCrateId);
  const isAllView = state.settings.activeCrateId === 'all';
  const titleText = isAllView
    ? 'Liked & All Mix'
    : (activeCrate?.name || 'Playlist');
  if ($('playlistTypeLabel')) {
    $('playlistTypeLabel').textContent = isAllView ? 'All Saved Tracks' : 'Public Playlist';
  }
  $('openedPlaylistTitle').textContent = titleText;
  $('npPanelCrate').textContent = titleText;
  const descEl = $('openedPlaylistDesc');
  const descText = activeCrate?.description ? String(activeCrate.description).trim() : '';
  if (descEl) {
    descEl.textContent = descText;
    descEl.hidden = !descText || isAllView;
  }
  const ownerDisplay = (state.currentUser?.displayName || state.currentUser?.username || 'Akshit').trim();
  if ($('plOwnerName')) $('plOwnerName').textContent = ownerDisplay;
  if ($('plOwnerAvatar')) {
    applyAvatarBox($('plOwnerAvatar'), state.currentUser?.avatar || '', ownerDisplay);
  }
  $('libCount').textContent = formatPlaylistSummary(filteredLib);

  const coverEl = $('openedPlaylistCover');
  const canCustomize = Boolean(activeCrate && !isAllView);
  const firstCover = activeCrate?.cover || filteredLib[0]?.thumbnail || '';
  if (isAllView) {
    coverEl.style.backgroundImage = '';
    coverEl.style.background = 'linear-gradient(135deg, var(--accent), var(--accent-2))';
    coverEl.style.color = '#090b12';
    coverEl.textContent = '♥';
  } else if (firstCover) {
    coverEl.style.background = '';
    coverEl.style.backgroundImage = `url(${firstCover})`;
    coverEl.textContent = '';
  } else {
    coverEl.style.background = '';
    coverEl.style.backgroundImage = '';
    coverEl.textContent = '🎵';
  }
  coverEl.classList.toggle('is-editable', canCustomize);
  coverEl.onclick = canCustomize ? () => openEditPlaylistModal(activeCrate.id) : null;

  const customizeBtn = $('customizePlaylistBtn');
  if (customizeBtn) {
    customizeBtn.hidden = !canCustomize;
    customizeBtn.onclick = canCustomize ? () => openEditPlaylistModal(activeCrate.id) : null;
  }

  if (canCustomize && filteredLib.length > 0) {
    autoRepairPlaylistTrackCovers(activeCrate, filteredLib);
  }

  const delBtn = $('deleteActivePlaylistBtn');
  const canDelete = Boolean(activeCrate && !PRESET_CRATE_IDS.has(activeCrate.id));
  delBtn.hidden = !canDelete;
  delBtn.onclick = canDelete ? async () => {
    await deleteCrateById(activeCrate.id);
    state.crates = state.crates.filter((c) => c.id !== activeCrate.id);
    await selectCrate('crate_haryanvi', false);
    setCenterView('home');
    pushSharedState();
    showToast(`Deleted "${activeCrate.name}"`);
  } : null;

  const hideDupPlCover = Boolean(
    activeCrate?.cover &&
    filteredLib.filter((t) => t.thumbnail === activeCrate.cover).length > 1
  );
  const ignoreThumb = hideDupPlCover ? activeCrate.cover : '';

  const previewEl = $('plMiniPreviewThumb');
  if (previewEl) {
    const firstTrackArt = filteredLib.find((t) => t.thumbnail && t.thumbnail !== ignoreThumb)?.thumbnail || '';
    previewEl.hidden = !firstTrackArt;
    previewEl.style.backgroundImage = firstTrackArt ? `url(${firstTrackArt})` : '';
  }
  $('plShuffleBtn')?.classList.toggle('active', Boolean(state.settings.shuffle));

  let visibleTracks = [...filteredLib];
  const filterQ = (state.plFilterQuery || '').trim().toLowerCase();
  if (filterQ) {
    visibleTracks = visibleTracks.filter((t) =>
      `${t.title || ''} ${t.artist || ''}`.toLowerCase().includes(filterQ)
    );
  }
  const sortMode = state.plSortBy || 'custom';
  if (sortMode === 'title') {
    visibleTracks.sort((a, b) => (a.title || '').localeCompare(b.title || ''));
  } else if (sortMode === 'artist') {
    visibleTracks.sort((a, b) => (a.artist || '').localeCompare(b.artist || ''));
  } else if (sortMode === 'duration_asc') {
    visibleTracks.sort((a, b) => (Number(a.duration) || 0) - (Number(b.duration) || 0));
  } else if (sortMode === 'duration_desc') {
    visibleTracks.sort((a, b) => (Number(b.duration) || 0) - (Number(a.duration) || 0));
  }

  container.innerHTML = '';
  const activeId = state.lastSnapshot?.activeTrack?.id;
  if ($('playlistTableHeader')) {
    $('playlistTableHeader').hidden = visibleTracks.length === 0;
  }

  if (visibleTracks.length === 0) {
    container.innerHTML = filterQ
      ? '<div class="empty-state">No songs match that filter in this playlist.</div>'
      : '<div class="empty-state">No songs in this playlist yet. Search above or use ⇄ Transfer to import playlists!</div>';
    return;
  }

  visibleTracks.forEach((track, idx) => {
    container.appendChild(buildTrackRow(track, {
      activeId,
      ignoreThumb,
      indexNum: idx + 1,
    }));
  });
}

function buildTrackRow(track, { activeId, badgeText = null, isQueueView = false, ignoreThumb = '', indexNum = null }) {
  const row = document.createElement('div');
  const hasIndex = Number.isFinite(indexNum);
  row.className = `track-row ${hasIndex ? 'has-index ' : ''}${track.id === activeId ? 'playing' : ''}`;
  row.dataset.trackId = track.id;
  row.onclick = () => startOrPlayTrack(track);

  if (hasIndex) {
    const idxEl = document.createElement('span');
    idxEl.className = 'track-idx';
    idxEl.textContent = track.id === activeId ? '▶' : String(indexNum);
    row.appendChild(idxEl);
  }

  const playBtn = document.createElement('button');
  playBtn.className = 'track-play-btn';
  playBtn.title = 'Play now';
  const rowThumb = track.thumbnail && track.thumbnail !== ignoreThumb ? track.thumbnail : '';
  if (rowThumb) {
    playBtn.style.backgroundImage = `url(${rowThumb})`;
    playBtn.style.backgroundSize = 'cover';
    playBtn.style.backgroundPosition = 'center';
    playBtn.innerHTML = '';
  } else {
    playBtn.textContent = '♫';
  }
  playBtn.onclick = (e) => {
    e.stopPropagation();
    startOrPlayTrack(track);
  };

  const info = document.createElement('div');
  info.className = 'track-info';
  const suffix = badgeText ? ` • ${badgeText}` : (track.playFullDefault ? ' • FULL' : '');
  const subText = hasIndex
    ? `${escapeHtml(track.artist || 'Unknown Artist')}${suffix}`
    : `${escapeHtml(track.artist)} • ${formatTime(track.duration)}${suffix}`;
  info.innerHTML = `
    <div class="track-name">${escapeHtml(track.title)}</div>
    <div class="track-sub">${subText}</div>
  `;

  const durCell = hasIndex ? document.createElement('span') : null;
  if (durCell) {
    durCell.className = 'track-dur-cell';
    durCell.textContent = formatTime(track.duration);
  }

  const actions = document.createElement('div');
  actions.className = 'track-actions';

  const plBtn = document.createElement('button');
  plBtn.className = 'icon-action';
  plBtn.title = 'Add to Playlist';
  plBtn.textContent = '+ Playlist';
  plBtn.onclick = (e) => {
    e.stopPropagation();
    openAddToPlaylistModal(track.id);
  };

  const queueBtn = document.createElement('button');
  queueBtn.className = 'icon-action';
  queueBtn.title = isQueueView ? 'Play now' : 'Add to Up Next';
  queueBtn.textContent = isQueueView ? '▶' : '+Q';
  queueBtn.onclick = (e) => {
    e.stopPropagation();
    if (isQueueView) startOrPlayTrack(track);
    else {
      state.manualQueueIds.push(track.id);
      showToast(`Queued "${track.title}"`);
      renderTrackList();
    }
  };

  const editBtn = document.createElement('button');
  editBtn.className = 'icon-action';
  editBtn.title = 'Customize song';
  editBtn.textContent = '✎';
  editBtn.onclick = (e) => {
    e.stopPropagation();
    openTrackEditor(track.id);
  };

  actions.append(plBtn, queueBtn, editBtn);
  if (durCell) row.append(playBtn, info, durCell, actions);
  else row.append(playBtn, info, actions);
  return row;
}

function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

function renderMfpMoreList(activeTrack) {
  const grid = $('mfpMoreGrid');
  if (!grid) return;
  const crate = state.crates.find((c) => c.id === state.settings.activeCrateId);
  const candidates = getFilteredLibraryTracks().filter((t) => t.id !== activeTrack?.id);
  const pool = candidates.length ? candidates : state.tracks.filter((t) => t.id !== activeTrack?.id);
  const nextTracks = pool.slice(0, 10);
  const key = `${activeTrack?.id || 'none'}:${crate?.id || 'all'}:${nextTracks.map((t) => t.id).join(',')}`;
  if (grid.dataset.renderedKey === key) return;
  grid.dataset.renderedKey = key;

  $('mfpMoreTitle').textContent = crate
    ? `More in ${crate.name}`
    : (activeTrack?.artist ? `Explore ${activeTrack.artist.split(',')[0]}` : 'Up Next in Mix');

  grid.innerHTML = '';
  if (!nextTracks.length) {
    const empty = document.createElement('span');
    empty.className = 'mfp-next-name';
    empty.textContent = 'Add more songs to build your mix queue.';
    grid.appendChild(empty);
    return;
  }
  for (const track of nextTracks) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'mfp-more-tile';
    const thumb = document.createElement('div');
    thumb.className = 'mfp-more-thumb';
    if (track.thumbnail) {
      thumb.style.backgroundImage = `url(${track.thumbnail})`;
    } else {
      thumb.textContent = '♫';
    }
    const label = document.createElement('span');
    label.className = 'mfp-more-song';
    label.textContent = track.title;
    btn.append(thumb, label);
    btn.onclick = () => startOrPlayTrack(track);
    grid.appendChild(btn);
  }
}

const lyricsMemoryCache = new Map();

function parseLrcLines(lrcText) {
  if (!lrcText) return [];
  const out = [];
  for (const rawLine of String(lrcText).split(/\r?\n/)) {
    const matches = [...rawLine.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
    if (!matches.length) continue;
    const text = rawLine.replace(/\[(\d+):(\d+(?:\.\d+)?)\]/g, '').trim();
    if (!text) continue;
    for (const m of matches) {
      const time = Number(m[1]) * 60 + Number(m[2]);
      if (Number.isFinite(time)) out.push({ time, text });
    }
  }
  out.sort((a, b) => a.time - b.time);
  return out;
}

function getLyricsTrackKey(track) {
  if (!track) return '';
  return `${track.id || ''}|${track.title || ''}|${track.artist || ''}`;
}

async function ensureLyricsLoaded(track) {
  const ly = state.lyrics;
  if (!track) return;
  const key = getLyricsTrackKey(track);
  if (ly.trackKey === key && (ly.loading || ly.renderedKey === key)) return;

  ly.trackKey = key;
  ly.renderedKey = '';
  ly.activeIdx = -1;
  ly.lines = [];
  ly.plainLines = [];
  ly.synced = false;

  if (lyricsMemoryCache.has(key)) {
    const cached = lyricsMemoryCache.get(key);
    ly.synced = cached.synced;
    ly.lines = cached.lines;
    ly.plainLines = cached.plainLines;
    ly.loading = false;
    renderLyricsViews(0);
    return;
  }

  ly.loading = true;
  const reqId = ++ly.requestId;
  renderLyricsViews(0);
  try {
    const params = new URLSearchParams({
      title: track.title || '',
      artist: track.artist || '',
      duration: String(Math.round(track.duration || 0)),
    });
    const res = await fetch(`/api/lyrics?${params.toString()}`, { headers: authHeaders() });
    if (ly.requestId !== reqId || ly.trackKey !== key) return;
    if (!res.ok) throw new Error('Lyrics unavailable');
    const data = await res.json();
    const lines = parseLrcLines(data.syncedLyrics || '');
    const plainLines = !lines.length && data.plainLyrics
      ? String(data.plainLyrics).split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
      : [];
    const entry = { synced: lines.length > 0, lines, plainLines };
    lyricsMemoryCache.set(key, entry);
    ly.synced = entry.synced;
    ly.lines = entry.lines;
    ly.plainLines = entry.plainLines;
  } catch (_) {
    if (ly.requestId !== reqId || ly.trackKey !== key) return;
    ly.lines = [];
    ly.plainLines = [];
    ly.synced = false;
  } finally {
    if (ly.requestId === reqId) {
      ly.loading = false;
      renderLyricsViews(state.lastSnapshot?.activeDeckId === 'B' ? state.lastSnapshot.deckB?.time || 0 : state.lastSnapshot?.deckA?.time || 0);
    }
  }
}

function renderLyricsViews(currentTimeSec = 0) {
  const ly = state.lyrics;
  const deskOverlay = $('deskLyricsOverlay');
  const mfpOverlay = $('mfpLyricsOverlay');
  const activeTrack = state.lastSnapshot?.activeTrack;
  const showOverlay = Boolean(ly.open && activeTrack);
  if (deskOverlay) deskOverlay.hidden = !showOverlay;
  if (mfpOverlay) mfpOverlay.hidden = !showOverlay;
  if ($('deskLyricsBtn')) $('deskLyricsBtn').classList.toggle('active', ly.open);
  if ($('mfpLyricsBtn')) $('mfpLyricsBtn').classList.toggle('active', ly.open);
  if (!showOverlay) return;

  const containers = [$('deskLyricsScroll'), $('mfpLyricsScroll')].filter(Boolean);
  if (ly.renderedKey !== ly.trackKey || ly.loading) {
    ly.renderedKey = ly.loading ? '' : ly.trackKey;
    for (const box of containers) {
      box.innerHTML = '';
      if (ly.loading) {
        box.innerHTML = skelLyricsHtml();
      } else if (ly.synced && ly.lines.length) {
        ly.lines.forEach((ln, idx) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'lyric-line';
          btn.dataset.idx = String(idx);
          btn.textContent = ln.text;
          btn.onclick = () => engine.seekActiveDeck(ln.time);
          box.appendChild(btn);
        });
      } else if (ly.plainLines.length) {
        ly.plainLines.forEach((txt) => {
          const div = document.createElement('div');
          div.className = 'lyric-line plain-line';
          div.textContent = txt;
          box.appendChild(div);
        });
      } else {
        box.innerHTML = '<div class="lyrics-status">Lyrics not available for this track yet.</div>';
      }
    }
    ly.activeIdx = -1;
  }

  if (!ly.synced || !ly.lines.length) return;
  let nextIdx = -1;
  const t = currentTimeSec + 0.18;
  for (let i = 0; i < ly.lines.length; i++) {
    if (ly.lines[i].time <= t) nextIdx = i;
    else break;
  }
  if (nextIdx === ly.activeIdx) return;
  ly.activeIdx = nextIdx;

  for (const box of containers) {
    const els = box.querySelectorAll('.lyric-line');
    els.forEach((el, idx) => {
      el.classList.toggle('active', idx === nextIdx);
      el.classList.toggle('past', nextIdx >= 0 && idx < nextIdx);
    });
    const activeEl = nextIdx >= 0 ? els[nextIdx] : null;
    if (activeEl) {
      activeEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }
}

function toggleLyricsOverlay() {
  if (!state.lastSnapshot?.activeTrack) {
    showToast('Play a song first to view lyrics.');
    return;
  }
  state.lyrics.open = !state.lyrics.open;
  if (state.lyrics.open) {
    ensureLyricsLoaded(state.lastSnapshot.activeTrack);
  }
  const activeDeck = state.lastSnapshot.activeDeckId === 'B' ? state.lastSnapshot.deckB : state.lastSnapshot.deckA;
  renderLyricsViews(activeDeck?.time || 0);
}

function renderDeckSnapshot(snap) {
  const { activeDeckId, isTransitioning, deckA, deckB, activeTrack, secondsToMix } = snap;
  const activeDeck = activeDeckId === 'A' ? deckA : deckB;
  const standbyDeck = activeDeckId === 'A' ? deckB : deckA;

  document.body.classList.toggle('no-active-track', !activeTrack);
  if (!activeTrack && document.body.classList.contains('mob-player-open')) {
    document.body.classList.remove('mob-player-open');
  }

  const npArt = $('npArtBox');
  const npFallback = $('npArtFallback');
  if (activeTrack?.thumbnail) {
    npArt.style.backgroundImage = `url(${activeTrack.thumbnail})`;
    npFallback.hidden = true;
  } else {
    npArt.style.backgroundImage = '';
    npFallback.hidden = false;
  }

  $('deckATitle').textContent = activeTrack?.title || 'Pick a song & press Play';
  $('deckAArtist').textContent = activeTrack?.artist || 'Haryanvi, Hindi, Punjabi & English ready';
  $('deckABpm').textContent = activeTrack ? `${activeTrack.bpm || 122} BPM` : '-- BPM';
  $('deckATime').textContent = `${formatTime(activeDeck.time)} / ${formatTime(activeDeck.duration)}`;
  $('deckBTitle').textContent = standbyDeck.track?.title || 'Auto-selected from playlist';

  // Bottom Timeline Bar Sync
  $('bpTitle').textContent = activeTrack?.title || 'Ready to Play';
  $('bpArtist').textContent = activeTrack?.artist || 'Pick any song';
  $('bpCurrentTime').textContent = formatTime(activeDeck.time);
  $('bpDuration').textContent = formatTime(activeDeck.duration);
  const bpArt = $('bpArtBox');
  if (activeTrack?.thumbnail) {
    bpArt.style.backgroundImage = `url(${activeTrack.thumbnail})`;
    bpArt.textContent = '';
  } else {
    bpArt.style.backgroundImage = '';
    bpArt.textContent = '♫';
  }

  const isPlaying = activeDeck.isPlaying;
  setElHidden('playIcon', isPlaying);
  setElHidden('pauseIcon', !isPlaying);
  $('brandPulse').classList.toggle('playing', isPlaying);

  const isFullNow = state.settings.playMode === 'full' || activeDeck.playFullOverride || activeTrack?.playFullDefault;
  $('activeModeTag').textContent = isFullNow ? 'FULL SONG' : 'AUTO-DJ HOOK';
  $('playFullCurrentBtn').classList.toggle('active', Boolean(isFullNow));
  $('playFullCurrentLabel').textContent = activeDeck.playFullOverride ? 'Playing Full ✓' : 'Play Full';

  const isSavedInCrate = Boolean(activeTrack && (activeTrack.crateIds || []).length > 0);
  $('addCurrentToPlaylistBtn').classList.toggle('saved', isSavedInCrate);
  setElHidden('bpSavePlusIcon', isSavedInCrate);
  setElHidden('bpSaveCheckIcon', !isSavedInCrate);
  $('bpShuffleBtn').classList.toggle('active', Boolean(state.settings.shuffle));

  let mixBadgeText = isPlaying ? 'PLAYING' : 'AUTO-DJ READY';
  if (isTransitioning) mixBadgeText = 'MIXING NEXT SONG...';
  else if (isPlaying && secondsToMix !== null) mixBadgeText = `MIXING IN ${formatTime(secondsToMix)}`;

  const badge = $('mixCountdownBadge');
  badge.classList.toggle('mixing', isTransitioning);
  $('mixCountdownText').textContent = mixBadgeText;

  const hookStart = activeTrack?.hookStart || 0;
  const hookEnd = activeTrack?.customHook && activeTrack.hookEnd > hookStart + 6
    ? activeTrack.hookEnd
    : Math.min(activeTrack?.duration || 35, hookStart + state.settings.hookDuration);

  const dur = Math.max(0, activeDeck.duration || activeTrack?.duration || 0);
  const pct = dur > 0 ? Math.max(0, Math.min(100, (activeDeck.time / dur) * 100)) : 0;
  if (!state.isScrubbing) {
    $('bpProgressFill').style.width = `${pct.toFixed(2)}%`;
  }
  const hookEl = $('bpHookRange');
  const mfpHookEl = $('mfpHookRange');
  if (activeTrack && dur > 0 && !isFullNow) {
    const hLeft = Math.max(0, Math.min(100, (hookStart / dur) * 100));
    const hWidth = Math.max(0, Math.min(100 - hLeft, ((hookEnd - hookStart) / dur) * 100));
    for (const el of [hookEl, mfpHookEl]) {
      if (!el) continue;
      el.hidden = false;
      el.style.left = `${hLeft.toFixed(2)}%`;
      el.style.width = `${hWidth.toFixed(2)}%`;
    }
  } else {
    if (hookEl) hookEl.hidden = true;
    if (mfpHookEl) mfpHookEl.hidden = true;
  }

  // Mobile Full-Screen Player Sync
  if ($('mobileFullPlayer')) {
    const activeCrate = state.crates.find((c) => c.id === state.settings.activeCrateId);
    $('mfpSourceTop').textContent = activeCrate ? 'Enjoying From' : 'Playing From';
    $('mfpSourceName').textContent = activeCrate ? activeCrate.name : 'Library';
    const mfpArt = $('mfpArtBox');
    const mfpFallback = $('mfpArtFallback');
    if (activeTrack?.thumbnail) {
      mfpArt.style.backgroundImage = `url(${activeTrack.thumbnail})`;
      mfpFallback.hidden = true;
    } else {
      mfpArt.style.backgroundImage = '';
      mfpFallback.hidden = false;
    }
    $('mfpTitle').textContent = activeTrack?.title || 'Pick a song & press Play';
    $('mfpArtist').textContent = activeTrack?.artist || 'Haryanvi, Hindi, Punjabi & English ready';
    setElHidden('mfpPlayIcon', isPlaying);
    setElHidden('mfpPauseIcon', !isPlaying);
    $('mfpShuffleBtn').classList.toggle('active', Boolean(state.settings.shuffle));
    $('mfpSaveBtn').classList.toggle('saved', isSavedInCrate);
    setElHidden('mfpSavePlusIcon', isSavedInCrate);
    setElHidden('mfpSaveCheckIcon', !isSavedInCrate);
    $('mfpModeBtn').classList.toggle('active', Boolean(isFullNow));
    $('mfpModeLabel').textContent = activeDeck.playFullOverride ? 'Playing Full ✓' : (isFullNow ? 'Full Song Mode' : 'Auto-DJ Hook');
    $('mfpNextUpName').textContent = standbyDeck.track?.title || 'Auto-selected';
    $('mfpDuration').textContent = formatTime(activeDeck.duration);
    if (!state.isScrubbing) {
      $('mfpCurrentTime').textContent = formatTime(activeDeck.time);
      $('mfpScrubFill').style.width = `${pct.toFixed(2)}%`;
    }
    renderMfpMoreList(activeTrack);
  }
  if (state.lyrics.open && activeTrack) {
    if (state.lyrics.trackKey !== getLyricsTrackKey(activeTrack)) {
      ensureLyricsLoaded(activeTrack);
    }
    renderLyricsViews(activeDeck.time || 0);
  } else if (!activeTrack && state.lyrics.open) {
    state.lyrics.open = false;
    renderLyricsViews(0);
  }
  syncMediaSession(activeTrack, isPlaying, activeDeck.time, dur);
}

let lastMediaTrackKey = '';
let lastMediaPosUpdate = 0;

function syncMediaSession(track, isPlaying, posSec, durSec) {
  if (!('mediaSession' in navigator)) return;
  try {
    const key = track ? `${track.id}:${track.title}:${track.thumbnail || ''}` : 'none';
    if (track && key !== lastMediaTrackKey && typeof window.MediaMetadata === 'function') {
      lastMediaTrackKey = key;
      const art = track.thumbnail
        ? [{ src: track.thumbnail, sizes: '512x512', type: 'image/jpeg' }]
        : [];
      navigator.mediaSession.metadata = new window.MediaMetadata({
        title: track.title || 'PARTY BY AKSHIT',
        artist: track.artist || 'PARTY BY AKSHIT',
        album: 'PARTY BY AKSHIT',
        artwork: art,
      });
    }
    navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
    const now = performance.now();
    if (
      track &&
      durSec > 1 &&
      typeof navigator.mediaSession.setPositionState === 'function' &&
      now - lastMediaPosUpdate > 900
    ) {
      lastMediaPosUpdate = now;
      navigator.mediaSession.setPositionState({
        duration: durSec,
        playbackRate: 1,
        position: Math.max(0, Math.min(durSec, posSec || 0)),
      });
    }
  } catch (_) {}
}

function renderAll() {
  applyThemeAndSettings();
  setCenterView(state.centerView);
  renderCrates();
  renderHomeDashboard();
  renderTrackList();
  if (state.lastSnapshot) renderDeckSnapshot(state.lastSnapshot);
}

// =========================================================
// Event Listeners & Init
// =========================================================

function bindEvents() {
  $('modeHookBtn').onclick = async () => {
    state.settings.playMode = 'hook';
    applyThemeAndSettings();
    await saveAndSyncSettings();
    showToast('Auto-DJ Mix: Plays hooks & mixes automatically');
  };
  $('modeFullBtn').onclick = async () => {
    state.settings.playMode = 'full';
    state.settings.fullAutoContinue = true;
    applyThemeAndSettings();
    await saveAndSyncSettings();
    showToast('Play Full Music: Plays full songs & auto-mixes next');
  };

  $('playPauseBtn').onclick = handlePlayPause;
  $('mixSkipBtn').onclick = handleMixSkip;
  $('hardSkipBtn').onclick = handleHardSkip;
  $('prevTrackBtn').onclick = handlePreviousTrack;
  $('bpShuffleBtn').onclick = async () => {
    state.settings.shuffle = !state.settings.shuffle;
    $('shuffleToggle').checked = Boolean(state.settings.shuffle);
    $('bpShuffleBtn').classList.toggle('active', Boolean(state.settings.shuffle));
    $('plShuffleBtn')?.classList.toggle('active', Boolean(state.settings.shuffle));
    await saveAndSyncSettings();
    showToast(state.settings.shuffle ? 'Shuffle On' : 'Shuffle Off');
  };
  $('playFullCurrentBtn').onclick = () => {
    const active = engine.togglePlayFullCurrent();
    if (!state.lastSnapshot?.activeTrack) {
      showToast('Play a song first.');
      return;
    }
    showToast(active ? 'Playing full song to the end!' : 'Back to Auto-DJ Hook mode.');
  };
  $('editCurrentHookBtn').onclick = () => {
    const id = state.lastSnapshot?.activeTrack?.id;
    if (id) openTrackEditor(id);
    else showToast('Play a song first.');
  };

  // Interactive Spotify-style Scrub Bar (Desktop mini-bar + Mobile Full-Screen Scrub Bar)
  const getActiveTrackDuration = () => {
    const snap = state.lastSnapshot;
    const activeDeck = snap?.activeDeckId === 'B' ? snap.deckB : snap?.deckA;
    return activeDeck?.duration || snap?.activeTrack?.duration || 0;
  };
  const applyScrubPreview = (ratio) => {
    const dur = getActiveTrackDuration();
    const widthPct = `${(ratio * 100).toFixed(2)}%`;
    const timeLabel = dur > 0 ? formatTime(ratio * dur) : '0:00';
    $('bpProgressFill').style.width = widthPct;
    if ($('mfpScrubFill')) $('mfpScrubFill').style.width = widthPct;
    if (dur > 0) {
      $('bpCurrentTime').textContent = timeLabel;
      if ($('mfpCurrentTime')) $('mfpCurrentTime').textContent = timeLabel;
    }
    return ratio * dur;
  };
  const attachScrubHandlers = (el, expandOnMobileMiniBar = false) => {
    if (!el) return;
    const getRatio = (clientX) => {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 ? Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) : 0;
    };
    el.addEventListener('pointerdown', (e) => {
      if (expandOnMobileMiniBar && window.innerWidth <= 820) {
        document.body.classList.add('mob-player-open');
        return;
      }
      const track = state.lastSnapshot?.activeTrack;
      if (!track) return;
      state.isScrubbing = true;
      el.classList.add('scrubbing');
      el.setPointerCapture?.(e.pointerId);
      applyScrubPreview(getRatio(e.clientX));
    });
    el.addEventListener('pointermove', (e) => {
      if (!state.isScrubbing) return;
      applyScrubPreview(getRatio(e.clientX));
    });
    const finishScrub = (e) => {
      if (!state.isScrubbing) return;
      state.isScrubbing = false;
      el.classList.remove('scrubbing');
      const sec = applyScrubPreview(getRatio(e.clientX));
      engine.seekActiveDeck(sec);
    };
    el.addEventListener('pointerup', finishScrub);
    el.addEventListener('pointercancel', finishScrub);
  };
  attachScrubHandlers($('activeWaveformWrap'), true);
  attachScrubHandlers($('mfpScrubWrap'), false);

  const updateVolumeVisuals = (vol) => {
    const muted = vol <= 0;
    setElHidden('volOnIcon', muted);
    setElHidden('volOffIcon', !muted);
    $('masterVolumeSlider').style.setProperty('--vol-pct', `${Math.round(vol * 100)}%`);
  };
  updateVolumeVisuals(state.settings.masterVolume ?? 0.9);

  let volHudTimer = null;
  let volSaveTimer = null;

  const setVolumeLive = (rawVol, { showHud = false, edgeBounce = '', persist = false } = {}) => {
    const vol = Math.max(0, Math.min(1, rawVol));
    engine.setMasterVolume(vol);
    state.settings.masterVolume = vol;
    $('masterVolumeSlider').value = Math.round(vol * 100);
    updateVolumeVisuals(vol);

    const artScale = (0.98 + vol * 0.04).toFixed(3);
    document.documentElement.style.setProperty('--art-vol-scale', showHud ? artScale : '1');

    if (showHud) {
      const hud = $('volumeGestureHud');
      const pct = Math.round(vol * 100);
      if (hud) {
        $('volHudPct').textContent = `${pct}%`;
        $('volHudFill').style.height = `${pct}%`;
        hud.classList.remove('vol-0', 'vol-1', 'vol-2', 'vol-3', 'stretch-top', 'stretch-bottom');
        hud.classList.add(pct === 0 ? 'vol-0' : pct < 35 ? 'vol-1' : pct < 72 ? 'vol-2' : 'vol-3');
        if (edgeBounce === 'top') hud.classList.add('stretch-top');
        if (edgeBounce === 'bottom') hud.classList.add('stretch-bottom');
        hud.classList.add('visible');
        clearTimeout(volHudTimer);
        volHudTimer = setTimeout(() => {
          hud.classList.remove('visible', 'stretch-top', 'stretch-bottom');
          document.documentElement.style.setProperty('--art-vol-scale', '1');
        }, 1100);
      }
    }

    if (persist) {
      clearTimeout(volSaveTimer);
      volSaveTimer = setTimeout(() => { saveAndSyncSettings(); }, 260);
    }
  };

  // BitChord-style finger slide UP/DOWN volume gesture (mobile artwork stage + desktop art)
  const attachVerticalVolumeGesture = (el) => {
    if (!el) return;
    let activePtr = null;
    let startY = 0;
    let startVol = 0.9;
    let moved = false;

    el.addEventListener('pointerdown', (e) => {
      if (e.button && e.button !== 0) return;
      activePtr = e.pointerId;
      startY = e.clientY;
      startVol = state.settings.masterVolume ?? 0.9;
      moved = false;
      el.setPointerCapture?.(e.pointerId);
    });

    el.addEventListener('pointermove', (e) => {
      if (activePtr !== e.pointerId) return;
      const dy = startY - e.clientY; // Positive = finger sliding UP -> volume UP
      if (!moved && Math.abs(dy) < 6) return;
      moved = true;
      const rawNext = startVol + dy / 220;
      const edge = rawNext >= 1 ? 'top' : rawNext <= 0 ? 'bottom' : '';
      setVolumeLive(rawNext, { showHud: true, edgeBounce: edge, persist: false });
      $('mfpVolHint')?.setAttribute('hidden', '');
    });

    const endSlide = (e) => {
      if (activePtr !== e.pointerId) return;
      activePtr = null;
      if (moved) {
        setVolumeLive(state.settings.masterVolume ?? 0.9, { showHud: true, persist: true });
      }
    };
    el.addEventListener('pointerup', endSlide);
    el.addEventListener('pointercancel', endSlide);

    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      const step = -Math.sign(e.deltaY) * 0.05;
      const next = (state.settings.masterVolume ?? 0.9) + step;
      const edge = next >= 1 ? 'top' : next <= 0 ? 'bottom' : '';
      setVolumeLive(next, { showHud: true, edgeBounce: edge, persist: true });
    }, { passive: false });
  };
  attachVerticalVolumeGesture($('mfpArtworkStage'));
  attachVerticalVolumeGesture($('npArtBox'));

  $('masterVolumeSlider').oninput = async (e) => {
    setVolumeLive(Number(e.target.value) / 100, { showHud: false, persist: true });
  };
  $('muteToggleBtn').onclick = async () => {
    const isMuted = (state.settings.masterVolume ?? 0.9) <= 0;
    setVolumeLive(isMuted ? 1 : 0, { showHud: true, persist: true });
  };

  if ('mediaSession' in navigator) {
    const handlers = {
      play: () => { if (!state.lastSnapshot?.deckA?.isPlaying && !state.lastSnapshot?.deckB?.isPlaying) handlePlayPause(); },
      pause: () => { if (state.lastSnapshot?.deckA?.isPlaying || state.lastSnapshot?.deckB?.isPlaying) handlePlayPause(); },
      previoustrack: () => handlePreviousTrack(),
      nexttrack: () => handleHardSkip(),
      seekto: (details) => { if (Number.isFinite(details?.seekTime)) engine.seekActiveDeck(details.seekTime); },
    };
    for (const [act, fn] of Object.entries(handlers)) {
      try { navigator.mediaSession.setActionHandler(act, fn); } catch (_) {}
    }
  }

  // Profile Hover / Tap Dropdown Menu (Profile, Settings, Sign Out)
  const menuWrap = $('profileMenuWrap');
  const closeDropdown = () => {
    menuWrap.classList.remove('open');
    $('openAccountChip').setAttribute('aria-expanded', 'false');
  };
  $('openAccountChip').onclick = (e) => {
    e.stopPropagation();
    const isOpen = menuWrap.classList.toggle('open');
    $('openAccountChip').setAttribute('aria-expanded', String(isOpen));
  };
  document.addEventListener('click', (e) => {
    if (!menuWrap.contains(e.target)) closeDropdown();
  });

  $('menuProfileBtn').onclick = () => {
    closeDropdown();
    renderAccountProfileUI();
    $('profileModal').showModal();
  };
  $('menuSettingsBtn').onclick = () => {
    closeDropdown();
    $('customizerModal').showModal();
  };
  const openOwnerDashboard = () => {
    closeDropdown();
    if (state.currentUser?.role !== 'owner') return;
    if (window.innerWidth <= 820) setMobileTab('home');
    setCenterView('owner');
  };
  $('topbarOwnerBtn') && ($('topbarOwnerBtn').onclick = openOwnerDashboard);
  $('menuOwnerPanelBtn') && ($('menuOwnerPanelBtn').onclick = openOwnerDashboard);
  $('ownerBackHomeBtn') && ($('ownerBackHomeBtn').onclick = () => setCenterView('home'));
  $('menuSignOutBtn').onclick = () => {
    closeDropdown();
    handleSignOut(false);
  };

  $('acctAvatarInput').onchange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      state.avatarDraft = await resizeAvatarFile(file);
      applyAvatarBox($('acctAvatarPreview'), state.avatarDraft, state.currentUser?.displayName || 'A');
    } catch (_) {
      showToast('Could not read image file');
    }
    e.target.value = '';
  };

  $('acctRemoveAvatarBtn').onclick = () => {
    state.avatarDraft = '';
    applyAvatarBox($('acctAvatarPreview'), '', $('acctDisplayNameInput').value || 'A');
  };

  $('saveAccountProfileBtn').onclick = async () => {
    const displayName = $('acctDisplayNameInput').value.trim();
    const bio = $('acctBioInput').value.trim();
    if (!displayName) {
      showToast('Please enter your name');
      return;
    }
    try {
      const res = await fetch('/api/account/profile', {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ displayName, bio, avatar: state.avatarDraft }),
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || 'Could not save profile');
        return;
      }
      state.currentUser = data.user;
      renderAccountProfileUI();
      showToast('Saved your account profile!');
    } catch (_) {
      showToast('Network error saving profile');
    }
  };
  $('quickTransitionSelect').onchange = async (e) => {
    state.settings.transitionStyle = e.target.value;
    applyThemeAndSettings();
    await saveAndSyncSettings();
  };
  $('quickCrossfadeRange').oninput = async (e) => {
    state.settings.crossfadeSec = Number(e.target.value);
    applyThemeAndSettings();
    await saveAndSyncSettings();
  };
  $('quickHookLenRange').oninput = async (e) => {
    state.settings.hookDuration = Number(e.target.value);
    applyThemeAndSettings();
    await saveAndSyncSettings();
  };
  $('energyFilterSelect').onchange = async (e) => {
    state.settings.energyFilter = e.target.value;
    state.journeyStep = 0;
    applyThemeAndSettings();
    renderTrackList();
    await saveAndSyncSettings();
  };
  const setStreamSource = async (src) => {
    const allowed = new Set(['jiosaavn', 'ytmusic', 'youtube', 'all']);
    const clean = allowed.has(src) ? src : 'jiosaavn';
    state.settings.streamSource = clean;
    applyThemeAndSettings();
    await saveAndSyncSettings();
    const deskQ = $('onlineSearchInput')?.value.trim();
    const mobQ = $('mobSearchInput')?.value.trim();
    if (!$('searchResultsDrawer').hidden && deskQ) {
      runOnlineSongSearch(deskQ);
    } else if (state.centerView === 'search' && mobQ && !$('mobSearchResultsWrap').hidden) {
      runOnlineSongSearch(mobQ, { inlineMode: true });
    }
  };
  if ($('streamSourceSelect')) {
    $('streamSourceSelect').onchange = (e) => setStreamSource(e.target.value);
  }
  document.querySelectorAll('.src-pill').forEach((btn) => {
    btn.onclick = () => setStreamSource(btn.dataset.source);
  });

  $('custVisualizerStyle').onchange = async (e) => {
    state.settings.visualizerStyle = e.target.value;
    applyThemeAndSettings();
    await saveAndSyncSettings();
  };
  $('bpmMatchToggle').onchange = async (e) => {
    state.settings.bpmMatch = e.target.checked;
    await saveAndSyncSettings();
  };
  $('shuffleToggle').onchange = async (e) => {
    state.settings.shuffle = e.target.checked;
    $('bpShuffleBtn').classList.toggle('active', Boolean(state.settings.shuffle));
    await saveAndSyncSettings();
  };
  document.querySelectorAll('.theme-swatch').forEach((btn) => {
    btn.onclick = async () => {
      state.settings.theme = btn.dataset.theme;
      applyThemeAndSettings();
      await saveAndSyncSettings();
    };
  });

  $('modalSignOutBtn').onclick = () => {
    $('profileModal').close();
    handleSignOut(false);
  };

  $('ownerOnlyToggle').onchange = async (e) => {
    try {
      const res = await fetch('/api/owner/config', {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ ownerOnly: e.target.checked }),
      });
      const data = await res.json();
      if (res.ok) {
        state.ownerOnly = data.ownerOnly;
        showToast(data.ownerOnly ? 'Locked to Owner Only!' : 'Public Sign Up / Sign In enabled');
      }
    } catch (_) {}
  };

  $('saveOwnerKeyBtn').onclick = async () => {
    const val = $('ownerKeyInput').value.trim();
    try {
      const res = await fetch('/api/owner/config', {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ ownerKey: val }),
      });
      const data = await res.json();
      if (res.ok) {
        state.ownerKey = data.ownerKey;
        $('ownerKeyInput').value = data.ownerKey;
        showToast('Updated Owner Passcode!');
      } else {
        showToast(data.error || 'Could not update passcode');
      }
    } catch (_) {}
  };

  $('refreshOwnerAccountsBtn').onclick = () => loadOwnerAccounts(true);

  $('deleteMyAccountBtn').onclick = async () => {
    if (state.currentUser?.role === 'owner') {
      showToast('Owner account cannot be deleted.');
      return;
    }
    const ok = window.confirm('Delete your account permanently? Your saved playlists and login will be removed from both Website and APK.');
    if (!ok) return;
    const btn = $('deleteMyAccountBtn');
    btn.disabled = true;
    const prevText = btn.textContent;
    btn.textContent = 'Deleting...';
    try {
      const res = await fetch('/api/account/delete', {
        method: 'POST',
        headers: authHeaders(),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || 'Could not delete account');
        return;
      }
      if ($('customizerModal')?.open) $('customizerModal').close();
      localStorage.removeItem(USER_KEY);
      await handleSignOut(false);
      showToast('Account deleted permanently.');
    } catch (_) {
      showToast('Network error deleting account');
    } finally {
      btn.disabled = state.currentUser?.role === 'owner';
      btn.textContent = prevText;
    }
  };

  $('copyOwnerLinkBtn').onclick = async () => {
    const key = state.ownerKey || $('ownerKeyInput').value.trim();
    const isLocalHost = ['127.0.0.1', 'localhost'].includes(window.location.hostname);
    const base = isLocalHost && state.lanUrl ? state.lanUrl : window.location.origin;
    const link = `${base}/?owner=${encodeURIComponent(key)}`;
    try {
      await navigator.clipboard.writeText(link);
      showToast(`Copied 1-tap Mobile link (${base})`);
    } catch (_) {
      prompt('Copy this Owner link for your phone:', link);
    }
  };

  // Search, Home Navigation & Tabs
  $('homeBtn').onclick = () => {
    setCenterView('home');
    renderCrates();
  };
  $('backToHomeBtn').onclick = () => {
    setCenterView('home');
    renderCrates();
  };
  $('homeShowAllMixesBtn').onclick = () => selectCrate('all', true);
  $('homeShowAllSongsBtn').onclick = () => selectCrate(state.homeFilter !== 'all' ? state.homeFilter : 'all', true);
  $('playActivePlaylistBtn').onclick = () => {
    const list = getFilteredLibraryTracks();
    if (list.length) startOrPlayTrack(list[0]);
    else showToast('Add a song to this playlist first!');
  };
  $('plShuffleBtn')?.addEventListener('click', () => $('bpShuffleBtn').click());
  $('plAddSongsBtn')?.addEventListener('click', () => {
    if (window.innerWidth <= 820) {
      setMobileTab('search');
      $('mobSearchInput')?.focus();
    } else {
      $('onlineSearchInput')?.focus();
    }
    showToast('Search a song to add, or use ⇄ Transfer!');
  });
  $('plFilterToggleBtn')?.addEventListener('click', () => {
    const inp = $('plFilterInput');
    if (!inp) return;
    inp.hidden = !inp.hidden;
    if (!inp.hidden) inp.focus();
    else {
      inp.value = '';
      state.plFilterQuery = '';
      renderTrackList();
    }
  });
  $('plFilterInput')?.addEventListener('input', (e) => {
    state.plFilterQuery = e.target.value || '';
    renderTrackList();
  });
  $('plSortSelect')?.addEventListener('change', (e) => {
    state.plSortBy = e.target.value || 'custom';
    renderTrackList();
  });
  document.querySelectorAll('#libFilterPills .lib-chip').forEach((btn) => {
    btn.onclick = () => {
      state.libFilter = btn.dataset.libfilter;
      document.querySelectorAll('#libFilterPills .lib-chip').forEach((b) => b.classList.toggle('active', b === btn));
      renderCrates();
    };
  });
  document.querySelectorAll('#homeChipBar .home-chip').forEach((btn) => {
    btn.onclick = () => {
      state.homeFilter = btn.dataset.homechip;
      renderHomeDashboard();
    };
  });
  $('onlineSearchForm').onsubmit = (e) => {
    e.preventDefault();
    clearTimeout(typeaheadSearchTimer);
    runOnlineSongSearch($('onlineSearchInput').value);
  };
  $('onlineSearchInput').addEventListener('input', (e) => {
    const val = e.target.value;
    clearTimeout(typeaheadSuggestTimer);
    clearTimeout(typeaheadSearchTimer);
    if (!val.trim()) {
      renderTypeaheadChips($('deskSuggestChips'), [], () => {});
      $('searchResultsDrawer').hidden = true;
      return;
    }
    $('searchResultsDrawer').hidden = false;
    typeaheadSuggestTimer = setTimeout(() => runLiveTypeaheadSuggest(val, { inlineMode: false }), 120);
    typeaheadSearchTimer = setTimeout(() => runOnlineSongSearch(val, { inlineMode: false }), 250);
  });
  $('closeSearchResultsBtn').onclick = () => { $('searchResultsDrawer').hidden = true; };
  document.addEventListener('click', (e) => {
    const searchWrap = $('searchResultsDrawer')?.parentElement;
    if (searchWrap && !searchWrap.contains(e.target)) {
      $('searchResultsDrawer').hidden = true;
    }
  });

  // Mobile Spotify-Style Bottom Navigation & Expandable Now-Playing Sheet
  document.body.dataset.mobTab = 'home';
  $('mobNavHome').onclick = () => {
    setMobileTab('home');
    setCenterView('home');
    renderCrates();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  $('mobNavSearch').onclick = () => {
    setMobileTab('search');
    renderSearchBrowsePage();
    setCenterView('search');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    setTimeout(() => $('mobSearchInput').focus(), 40);
  };
  $('mobSearchForm').onsubmit = (e) => {
    e.preventDefault();
    clearTimeout(typeaheadSearchTimer);
    runOnlineSongSearch($('mobSearchInput').value, { inlineMode: true });
  };
  $('mobSearchInput').addEventListener('input', (e) => {
    const val = e.target.value;
    clearTimeout(typeaheadSuggestTimer);
    clearTimeout(typeaheadSearchTimer);
    if (!val.trim()) {
      renderTypeaheadChips($('mobSuggestChips'), [], () => {});
      $('mobSearchResultsWrap').hidden = true;
      return;
    }
    $('mobSearchResultsWrap').hidden = false;
    typeaheadSuggestTimer = setTimeout(() => runLiveTypeaheadSuggest(val, { inlineMode: true }), 120);
    typeaheadSearchTimer = setTimeout(() => runOnlineSongSearch(val, { inlineMode: true }), 250);
  });
  $('mobSearchClearBtn').onclick = () => {
    $('mobSearchInput').value = '';
    renderTypeaheadChips($('mobSuggestChips'), [], () => {});
    $('mobSearchResultsWrap').hidden = true;
    $('mobSearchInput').focus();
  };
  $('mobNavLibrary').onclick = () => {
    setMobileTab('library');
    renderCrates();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  $('mobNavTransfer').onclick = () => openTransferModal();
  $('mobNavCreate').onclick = () => openCreatePlaylistModal(false);

  const openMobilePlayerSheet = () => {
    if (window.innerWidth <= 820) {
      document.body.classList.add('mob-player-open');
    }
  };
  $('bpArtBox').onclick = openMobilePlayerSheet;
  $('bpTitle').parentElement.onclick = openMobilePlayerSheet;
  $('mobClosePlayerSheetBtn').onclick = () => document.body.classList.remove('mob-player-open');
  $('mfpCloseBtn').onclick = () => document.body.classList.remove('mob-player-open');
  $('mfpMenuBtn').onclick = () => $('editCurrentHookBtn').click();
  $('mfpEditHookBtn').onclick = () => $('editCurrentHookBtn').click();
  $('mfpSaveBtn').onclick = () => $('addCurrentToPlaylistBtn').click();
  $('mfpShuffleBtn').onclick = () => $('bpShuffleBtn').click();
  $('mfpPrevBtn').onclick = handlePreviousTrack;
  $('mfpPlayPauseBtn').onclick = handlePlayPause;
  $('mfpNextBtn').onclick = handleHardSkip;
  $('mfpMixBtn').onclick = handleMixSkip;
  $('mfpModeBtn').onclick = () => $('playFullCurrentBtn').click();
  $('mfpLyricsBtn') && ($('mfpLyricsBtn').onclick = toggleLyricsOverlay);
  $('deskLyricsBtn') && ($('deskLyricsBtn').onclick = toggleLyricsOverlay);
  [$('mfpLyricsOverlay'), $('deskLyricsOverlay')].forEach((ov) => {
    if (!ov) return;
    ov.addEventListener('pointerdown', (e) => e.stopPropagation());
    ov.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
  });
  if ($('mfpUpNextToggleBtn')) {
    $('mfpUpNextToggleBtn').onclick = () => $('mfpMoreCard')?.classList.toggle('expanded');
  }
  if ($('mfpQueueToggleBtn')) {
    $('mfpQueueToggleBtn').onclick = () => {
      const card = $('mfpMoreCard');
      if (!card) return;
      card.classList.add('expanded');
      card.scrollIntoView({ behavior: 'smooth', block: 'end' });
    };
  }

  // Sleep Timer Controller
  let sleepEndAtMs = 0;
  let sleepTickId = null;

  const updateSleepTimerUI = () => {
    const badge = $('mfpSleepBadge');
    const bpBtn = $('bpSleepBtn');
    const mfpBtn = $('mfpSleepBtn');
    const liveStat = $('sleepTimerLiveStatus');
    const offBtn = $('sleepTimerOffBtn');

    if (engine.sleepOnTrackEnd) {
      if (badge) { badge.hidden = false; badge.textContent = '⏱ End of song'; }
      bpBtn?.classList.add('active');
      mfpBtn?.classList.add('active-sleep');
      if (liveStat) liveStat.textContent = 'Music will stop at end of current song';
      if (offBtn) offBtn.hidden = false;
      return;
    }

    if (sleepEndAtMs > 0) {
      const remSec = Math.max(0, Math.ceil((sleepEndAtMs - Date.now()) / 1000));
      const mm = Math.floor(remSec / 60);
      const ss = (remSec % 60).toString().padStart(2, '0');
      const label = `${mm}:${ss}`;
      if (badge) { badge.hidden = false; badge.textContent = `⏱ ${label}`; }
      bpBtn?.classList.add('active');
      mfpBtn?.classList.add('active-sleep');
      if (liveStat) liveStat.textContent = `Stops in ${label}`;
      if (offBtn) offBtn.hidden = false;
      return;
    }

    if (badge) badge.hidden = true;
    bpBtn?.classList.remove('active');
    mfpBtn?.classList.remove('active-sleep');
    if (liveStat) liveStat.textContent = 'No sleep timer active';
    if (offBtn) offBtn.hidden = true;
    document.querySelectorAll('.sleep-preset-btn').forEach((b) => b.classList.remove('active'));
  };

  const clearSleepTimer = (silent = false) => {
    sleepEndAtMs = 0;
    engine.sleepOnTrackEnd = false;
    if (sleepTickId) { clearInterval(sleepTickId); sleepTickId = null; }
    updateSleepTimerUI();
    if (!silent) showToast('Sleep timer turned off');
  };

  const finishSleepTimerNow = () => {
    clearSleepTimer(true);
    const active = engine.decks[engine.activeDeckId];
    const startVol = state.settings.masterVolume ?? 0.9;
    let step = 0;
    const fadeTimer = setInterval(() => {
      step++;
      const frac = Math.max(0, 1 - step / 10);
      engine.setMasterVolume(startVol * frac);
      if (step >= 10) {
        clearInterval(fadeTimer);
        if (active?.isPlaying) engine.togglePlayPause();
        engine.setMasterVolume(startVol);
        showToast('Sleep timer ended — music paused.');
      }
    }, 150);
  };

  engine.onSleepTrackEnded = () => {
    clearSleepTimer(true);
    showToast('Sleep timer ended after song.');
  };

  const setSleepPreset = (val) => {
    clearSleepTimer(true);
    document.querySelectorAll('.sleep-preset-btn').forEach((b) => b.classList.toggle('active', b.dataset.minutes === String(val)));
    if (val === 'end') {
      engine.sleepOnTrackEnd = true;
      updateSleepTimerUI();
      showToast('Sleep timer set for end of current song');
    } else {
      const mins = Math.max(1, Number(val) || 15);
      sleepEndAtMs = Date.now() + mins * 60 * 1000;
      updateSleepTimerUI();
      sleepTickId = setInterval(() => {
        if (sleepEndAtMs > 0 && Date.now() >= sleepEndAtMs) {
          finishSleepTimerNow();
        } else {
          updateSleepTimerUI();
        }
      }, 1000);
      showToast(`Sleep timer set for ${mins} minutes`);
    }
    if ($('sleepTimerModal')?.open) $('sleepTimerModal').close();
  };

  const openSleepModal = () => {
    updateSleepTimerUI();
    $('sleepTimerModal')?.showModal();
  };
  $('bpSleepBtn') && ($('bpSleepBtn').onclick = openSleepModal);
  $('mfpSleepBtn') && ($('mfpSleepBtn').onclick = openSleepModal);
  $('sleepTimerOffBtn') && ($('sleepTimerOffBtn').onclick = () => {
    clearSleepTimer(false);
    $('sleepTimerModal')?.close();
  });
  document.querySelectorAll('.sleep-preset-btn').forEach((btn) => {
    btn.onclick = () => setSleepPreset(btn.dataset.minutes);
  });
  const applyCustomSleep = () => {
    const val = parseInt($('customSleepMinutesInput')?.value || '', 10);
    if (!Number.isFinite(val) || val < 1 || val > 480) {
      showToast('Enter minutes between 1 and 480.');
      return;
    }
    setSleepPreset(val);
    if ($('customSleepMinutesInput')) $('customSleepMinutesInput').value = '';
  };
  $('setCustomSleepBtn') && ($('setCustomSleepBtn').onclick = applyCustomSleep);
  $('customSleepMinutesInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      applyCustomSleep();
    }
  });

  $('newCrateBtn').onclick = () => openCreatePlaylistModal(false);
  $('addCurrentToPlaylistBtn').onclick = () => {
    const activeTrack = state.lastSnapshot?.activeTrack;
    if (activeTrack) openAddToPlaylistModal(activeTrack);
    else showToast('Play a song first to save it to a playlist.');
  };
  $('atpCreateNewBtn').onclick = () => {
    $('addToPlaylistModal').close();
    openCreatePlaylistModal(true);
  };
  document.querySelectorAll('.emoji-opt').forEach((btn) => {
    btn.onclick = () => {
      state.selectedPlaylistEmoji = btn.dataset.emoji;
      document.querySelectorAll('.emoji-opt').forEach((b) => b.classList.toggle('active', b === btn));
    };
  });
  $('createPlaylistForm').onsubmit = async (e) => {
    e.preventDefault();
    const raw = $('newPlaylistNameInput').value.trim();
    if (!raw) return;
    const crate = { id: uid('crate'), name: `${state.selectedPlaylistEmoji} ${raw}`, lastUsedAt: Date.now() };
    await saveCrate(crate);
    state.crates.push(crate);

    if (state.pendingAddAfterCreate && state.atpTrack) {
      const track = state.atpTrack;
      const set = new Set(track.crateIds || []);
      set.add(crate.id);
      track.crateIds = Array.from(set);
      if (!state.tracks.some((t) => t.id === track.id)) {
        state.tracks.unshift(track);
      }
      await saveTrack(track);
      pushSharedState();
      state.pendingAddAfterCreate = false;
      $('createPlaylistModal').close();
      await selectCrate(crate.id);
      showToast(`Created "${crate.name}" & saved song!`);
      return;
    }

    $('createPlaylistModal').close();
    await selectCrate(crate.id);
    pushSharedState();
    showToast(`Created playlist "${crate.name}"`);
  };

  $('editPlCoverUrlInput')?.addEventListener('input', (e) => {
    setEditPlCoverPreview(e.target.value.trim());
  });
  $('editPlRemoveCoverBtn')?.addEventListener('click', () => {
    if ($('editPlCoverUrlInput')) $('editPlCoverUrlInput').value = '';
    setEditPlCoverPreview('');
  });
  $('editPlCoverFileInput')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const dataUrl = await resizeSquareImageFile(file, 320, 0.82);
      if ($('editPlCoverUrlInput')) $('editPlCoverUrlInput').value = dataUrl;
      setEditPlCoverPreview(dataUrl);
    } catch {
      showToast('Could not read that image file.');
    }
  });
  $('editPlFixCoversBtn')?.addEventListener('click', async () => {
    const crate = state.crates.find((c) => c.id === editPlState.crateId);
    if (!crate) return;
    const tracksInDraft = editPlState.trackIds
      .map((id) => state.tracks.find((t) => t.id === id))
      .filter(Boolean);
    const btn = $('editPlFixCoversBtn');
    const prevLabel = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Fixing covers...';
    try {
      const fixedCount = await repairPlaylistTrackCovers(crate, tracksInDraft, { silent: false, force: true });
      renderEditPlTracksList();
      if (fixedCount === 0) {
        showToast('All songs in this playlist already have artwork.');
      }
    } finally {
      btn.disabled = false;
      btn.textContent = prevLabel;
    }
  });
  $('editPlaylistForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const crate = state.crates.find((c) => c.id === editPlState.crateId);
    if (!crate) return;
    const newName = $('editPlNameInput')?.value.trim();
    if (!newName) {
      showToast('Please enter a playlist name.');
      return;
    }
    const newDesc = $('editPlDescInput')?.value.trim() || '';
    const newCover = $('editPlCoverUrlInput')?.value.trim() || '';
    const oldOrder = Array.isArray(crate.trackIds) ? crate.trackIds : [];
    const oldTracks = getOrderedPlaylistTracks(crate);
    const keptSet = new Set(editPlState.trackIds);

    crate.name = newName;
    crate.description = newDesc;
    crate.cover = newCover;
    crate.trackIds = [...editPlState.trackIds];
    crate.lastUsedAt = Date.now();
    await saveCrate(crate);

    // Unlink any songs removed inside the editor from this playlist
    for (const tr of oldTracks) {
      if (!keptSet.has(tr.id)) {
        const nextIds = (tr.crateIds || []).filter((cid) => cid !== crate.id);
        tr.crateIds = nextIds;
        await saveTrack(tr);
      }
    }
    if (oldOrder.length === 0 && editPlState.trackIds.length > 0) {
      crate.trackIds = [...editPlState.trackIds];
      await saveCrate(crate);
    }

    $('editPlaylistModal')?.close();
    renderCrates();
    renderTrackList();
    renderHomeDashboard();
    await pushSharedState();
    showToast(`Saved "${crate.name}"`);
  });

// Add Music & Playlist Transfer Modals
  $('openAddMusicBtn').onclick = () => {
    $('profileMenuWrap')?.classList.remove('open');
    $('addMusicModal').showModal();
  };
  $('openTransferBtn').onclick = openTransferModal;
  $('addModalTransferBtn').onclick = () => { $('addMusicModal').close(); openTransferModal(); };
  $('transferTabLink').onclick = () => switchTransferTab('link');
  $('transferTabText').onclick = () => switchTransferTab('text');
  $('transferLinkForm').onsubmit = (e) => {
    e.preventDefault();
    handleTransferParse({ url: $('transferUrlInput').value.trim() });
  };
  $('transferParseTextBtn').onclick = () => {
    handleTransferParse({ text: $('transferTextInput').value });
  };
  $('transferPickFileBtn').onclick = () => $('transferFileInput').click();
  $('transferFileInput').onchange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    $('transferTextInput').value = text;
    e.target.value = '';
    handleTransferParse({ text });
  };
  $('transferTargetCrateSelect').onchange = () => {
    $('transferNewNameWrap').hidden = $('transferTargetCrateSelect').value !== '__new__';
  };
  $('transferToggleAllBtn').onclick = () => {
    const allSelected = state.transfer.songs.every((s) => s.selected);
    state.transfer.songs.forEach((s) => { s.selected = !allSelected; });
    renderTransferSongsList();
  };
  $('transferStartBtn').onclick = handleTransferStart;
  $('modalPickFilesBtn').onclick = () => { $('addMusicModal').close(); $('fileInput').click(); };
  $('fileInput').onchange = (e) => { ingestFiles(e.target.files); e.target.value = ''; };
  $('addUrlForm').onsubmit = handleAddUrlSubmit;
  $('restoreDemosBtn').onclick = async () => {
    await seedPresets(true);
    $('addMusicModal').close();
    renderAll();
    showToast('Starter songs restored!');
  };

  // Track Editor Modal
  $('editHookStartRange').oninput = (e) => {
    state.editHookStart = Number(e.target.value);
    if (state.editHookEnd <= state.editHookStart + 4) {
      state.editHookEnd = Math.min(Number($('editHookEndRange').max), state.editHookStart + 6);
      $('editHookEndRange').value = state.editHookEnd;
    }
    updateEditorHookUI();
  };
  $('editHookEndRange').oninput = (e) => {
    state.editHookEnd = Number(e.target.value);
    if (state.editHookEnd <= state.editHookStart + 4) {
      state.editHookStart = Math.max(0, state.editHookEnd - 6);
      $('editHookStartRange').value = state.editHookStart;
    }
    updateEditorHookUI();
  };
  $('editorWaveformCanvas').onclick = (e) => {
    const track = state.tracks.find((t) => t.id === state.editingTrackId);
    if (!track) return;
    const rect = $('editorWaveformCanvas').getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const sec = Number((ratio * (track.duration || 180)).toFixed(1));
    state.editHookStart = Math.min(sec, (track.duration || 180) - 6);
    if (state.editHookEnd <= state.editHookStart + 5) {
      state.editHookEnd = Math.min(track.duration || 180, state.editHookStart + 35);
    }
    $('editHookStartRange').value = state.editHookStart;
    $('editHookEndRange').value = state.editHookEnd;
    updateEditorHookUI();
  };
  $('previewHookBtn').onclick = async () => {
    const track = state.tracks.find((t) => t.id === state.editingTrackId);
    if (!track) return;
    await startOrPlayTrack(track);
    engine.seekActiveDeck(state.editHookStart);
  };
  $('saveTrackEditsBtn').onclick = saveTrackEdits;
  $('deleteTrackBtn').onclick = async () => {
    const id = state.editingTrackId;
    if (!id) return;
    await deleteTrackById(id);
    state.tracks = state.tracks.filter((t) => t.id !== id);
    state.manualQueueIds = state.manualQueueIds.filter((x) => x !== id);
    pushSharedState();
    $('trackEditorModal').close();
    showToast('Song removed');
    renderAll();
  };

  document.querySelectorAll('[data-close]').forEach((btn) => {
    btn.onclick = () => $(btn.dataset.close)?.close();
  });

  window.addEventListener('keydown', (e) => {
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.code === 'Space') {
      e.preventDefault();
      handlePlayPause();
    } else if (e.key.toLowerCase() === 'n' && e.shiftKey) {
      e.preventDefault();
      handleHardSkip();
    } else if (e.key.toLowerCase() === 'n') {
      e.preventDefault();
      handleMixSkip();
    } else if (e.key.toLowerCase() === 'f') {
      e.preventDefault();
      $('playFullCurrentBtn').click();
    } else if (e.key.toLowerCase() === 'h') {
      e.preventDefault();
      if (state.settings.playMode === 'hook') $('modeFullBtn').click();
      else $('modeHookBtn').click();
    }
  });
}

// =========================================================
// Transfer Playlists from Other Platforms (Spotify / YT Music / Gaana)
// =========================================================

function setTransferStatus(msg = '') {
  const el = $('transferStatusMsg');
  if (!el) return;
  el.textContent = msg;
  el.hidden = !msg;
}

function switchTransferTab(mode) {
  const isLink = mode === 'link';
  $('transferTabLink').classList.toggle('active', isLink);
  $('transferTabText').classList.toggle('active', !isLink);
  $('transferLinkPane').hidden = !isLink;
  $('transferTextPane').hidden = isLink;
  setTransferStatus('');
}

function populateTransferTargetSelect(suggestedName = '') {
  const sel = $('transferTargetCrateSelect');
  sel.innerHTML = '<option value="__new__">+ Create New Playlist</option>';
  for (const crate of getOrderedCrates()) {
    const opt = document.createElement('option');
    opt.value = crate.id;
    opt.textContent = crate.name;
    sel.appendChild(opt);
  }
  sel.value = '__new__';
  $('transferNewNameWrap').hidden = false;
  $('transferPlaylistNameInput').value = (suggestedName || 'Imported Mix').slice(0, 40);
}

function updateTransferSelectedCount() {
  const checked = state.transfer.songs.filter((s) => s.selected).length;
  const total = state.transfer.songs.length;
  $('transferDetectedBadge').textContent = `${state.transfer.platform || 'Playlist'} • ${checked}/${total} selected`;
  $('transferToggleAllBtn').textContent = checked === total ? 'Deselect All' : 'Select All';
  $('transferStartBtn').textContent = checked > 0 ? `Transfer ${checked} Song${checked === 1 ? '' : 's'}` : 'Select Songs';
  $('transferStartBtn').disabled = checked === 0 || state.transfer.importing;
}

function renderTransferSongsList() {
  const list = $('transferSongsList');
  list.innerHTML = '';
  state.transfer.songs.forEach((song, idx) => {
    const row = document.createElement('label');
    row.className = 'transfer-song-row';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = Boolean(song.selected);
    cb.disabled = state.transfer.importing;
    cb.onchange = () => {
      state.transfer.songs[idx].selected = cb.checked;
      updateTransferSelectedCount();
    };

    const info = document.createElement('div');
    info.className = 'transfer-song-info';
    info.innerHTML = `
      <div class="transfer-song-title">${escapeHtml(song.title)}</div>
      <div class="transfer-song-artist">${escapeHtml(song.artist || 'Auto-detect artist')}</div>
    `;

    const dur = document.createElement('span');
    dur.className = 'transfer-song-dur';
    dur.textContent = song.duration ? formatTime(song.duration) : '';

    row.appendChild(cb);
    row.appendChild(info);
    row.appendChild(dur);
    list.appendChild(row);
  });
  updateTransferSelectedCount();
}

function openTransferModal() {
  if (state.transfer.importing) return;
  state.transfer = { songs: [], platform: '', playlistCover: '', importing: false };
  $('transferUrlInput').value = '';
  $('transferTextInput').value = '';
  $('transferPreviewSection').hidden = true;
  if ($('transferLoadingSkeleton')) $('transferLoadingSkeleton').hidden = true;
  $('transferProgressWrap').hidden = true;
  $('transferProgressFill').style.width = '0%';
  setTransferStatus('');
  switchTransferTab('link');
  populateTransferTargetSelect('');
  $('transferStartBtn').disabled = true;
  $('transferStartBtn').textContent = 'Transfer Selected Songs';
  $('transferMusicModal').showModal();
}

async function handleTransferParse({ url = '', text = '' }) {
  if (state.transfer.importing) return;
  setTransferStatus('');
  $('transferPreviewSection').hidden = true;
  if ($('transferLoadingSkeleton')) $('transferLoadingSkeleton').hidden = false;
  $('transferFetchUrlBtn').disabled = true;
  $('transferParseTextBtn').disabled = true;
  const origLinkLabel = $('transferFetchUrlBtn').textContent;
  const origTextLabel = $('transferParseTextBtn').textContent;
  if (url) $('transferFetchUrlBtn').textContent = 'Loading...';
  if (text) $('transferParseTextBtn').textContent = 'Reading...';

  try {
    const res = await fetch('/api/transfer/parse', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ url, text }),
    });
    const data = await res.json();
    if (!res.ok) {
      setTransferStatus(data.error || 'Could not read songs from that source.');
      return;
    }
    const songs = (data.songs || []).map((s) => ({ ...s, selected: true }));
    if (!songs.length) {
      setTransferStatus('No songs found. Make sure the playlist is public or paste the list.');
      return;
    }
    state.transfer.songs = songs;
    state.transfer.platform = data.platform || 'Playlist';
    state.transfer.playlistCover = data.playlistCover || '';
    populateTransferTargetSelect(data.playlistTitle || `${data.platform} Mix`);
    $('transferPreviewSection').hidden = false;
    renderTransferSongsList();
  } catch (err) {
    setTransferStatus(err.message || 'Failed to load playlist.');
  } finally {
    if ($('transferLoadingSkeleton')) $('transferLoadingSkeleton').hidden = true;
    $('transferFetchUrlBtn').disabled = false;
    $('transferParseTextBtn').disabled = false;
    $('transferFetchUrlBtn').textContent = origLinkLabel;
    $('transferParseTextBtn').textContent = origTextLabel;
  }
}

async function handleTransferStart() {
  if (state.transfer.importing) return;
  const selected = state.transfer.songs.filter((s) => s.selected);
  if (!selected.length) return;

  state.transfer.importing = true;
  $('transferStartBtn').disabled = true;
  $('transferFetchUrlBtn').disabled = true;
  $('transferParseTextBtn').disabled = true;
  $('transferProgressWrap').hidden = false;
  setTransferStatus('');

  try {
    let targetCrateId = $('transferTargetCrateSelect').value;
    let targetCrateName = '';
    let targetCrate = null;
    if (targetCrateId === '__new__') {
      const cleanName = ($('transferPlaylistNameInput').value || 'Imported Playlist').trim();
      targetCrate = {
        id: uid('crate'),
        name: `🎶 ${cleanName}`,
        cover: state.transfer.playlistCover || '',
        trackIds: [],
        lastUsedAt: Date.now(),
      };
      await saveCrate(targetCrate);
      state.crates.push(targetCrate);
      targetCrateId = targetCrate.id;
      targetCrateName = targetCrate.name;
    } else {
      targetCrate = state.crates.find((c) => c.id === targetCrateId) || null;
      targetCrateName = targetCrate?.name || 'Playlist';
      if (targetCrate) {
        targetCrate.lastUsedAt = Date.now();
        if (!targetCrate.cover && state.transfer.playlistCover) {
          targetCrate.cover = state.transfer.playlistCover;
        }
        await saveCrate(targetCrate);
      }
    }

    const batchSize = 10;
    let processed = 0;
    let addedCount = 0;
    let linkedCount = 0;
    let skippedCount = 0;
    const orderedIds = Array.isArray(targetCrate?.trackIds) ? [...targetCrate.trackIds] : [];
    const seenOrderIds = new Set(orderedIds);

    for (let i = 0; i < selected.length; i += batchSize) {
      const chunk = selected.slice(i, i + batchSize);
      $('transferProgressLabel').textContent = `Finding HD audio: ${processed} / ${selected.length}...`;
      $('transferProgressFill').style.width = `${Math.max(6, Math.round((processed / selected.length) * 100))}%`;

      const res = await fetch('/api/transfer/match', {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ items: chunk }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `Match failed (${res.status})`);
      }
      const results = data.results || [];

      for (const m of results) {
        if (!m?.matched || (!m.videoId && !m.url)) {
          skippedCount += 1;
          continue;
        }
        const existing = state.tracks.find((t) =>
          (m.saavnId && t.saavnId === m.saavnId) ||
          (m.url && t.url === m.url) ||
          (m.videoId && t.videoId === m.videoId)
        );
        if (existing) {
          const plCover = targetCrate?.cover || state.transfer.playlistCover || '';
          if (m.thumbnail && m.thumbnail !== plCover && (!existing.thumbnail || existing.thumbnail === plCover)) {
            existing.thumbnail = m.thumbnail;
          }
          const set = new Set(existing.crateIds || []);
          if (!set.has(targetCrateId)) {
            set.add(targetCrateId);
            existing.crateIds = Array.from(set);
            await saveTrack(existing);
            linkedCount += 1;
          }
          if (!seenOrderIds.has(existing.id)) {
            seenOrderIds.add(existing.id);
            orderedIds.push(existing.id);
          }
        } else {
          const guessEnergy = /dj|remix|banger|bass|club|party/i.test(m.title || '') ? 'banger' : 'peak';
          const track = (m.sourceType === 'audio' && m.url)
            ? buildDirectAudioTrackObj({
                saavnId: m.saavnId || '',
                url: m.url,
                title: m.title,
                artist: m.artist,
                duration: m.duration || 190,
                energy: guessEnergy,
                thumbnail: m.thumbnail || '',
              })
            : buildYouTubeTrackObj({
                videoId: m.videoId,
                title: m.title,
                artist: m.artist,
                duration: m.duration || 190,
                energy: guessEnergy,
                thumbnail: m.thumbnail || '',
              });
          track.crateIds = [targetCrateId];
          await saveTrack(track);
          state.tracks.push(track);
          if (!seenOrderIds.has(track.id)) {
            seenOrderIds.add(track.id);
            orderedIds.push(track.id);
          }
          addedCount += 1;
        }
      }

      processed += chunk.length;
      $('transferProgressFill').style.width = `${Math.round((processed / selected.length) * 100)}%`;
    }

    if (targetCrate) {
      targetCrate.trackIds = orderedIds;
      await saveCrate(targetCrate);
    }

    $('transferProgressLabel').textContent = `Done! Transferred ${addedCount + linkedCount} songs.`;
    await pushSharedState();
    await selectCrate(targetCrateId);
    $('transferMusicModal').close();
    const totalAdded = addedCount + linkedCount;
    const extra = skippedCount > 0 ? ` (${skippedCount} unavailable)` : '';
    showToast(`Transferred ${totalAdded} song${totalAdded === 1 ? '' : 's'} into "${targetCrateName}"${extra}`);
  } catch (err) {
    setTransferStatus(err.message || 'Transfer failed.');
  } finally {
    state.transfer.importing = false;
    $('transferStartBtn').disabled = false;
    $('transferFetchUrlBtn').disabled = false;
    $('transferParseTextBtn').disabled = false;
  }
}


function authHeaders(extra = {}) {
  const headers = { ...extra };
  if (state.authToken) headers.Authorization = `Bearer ${state.authToken}`;
  return headers;
}

async function pushSharedState() {
  if (!state.authToken) return;
  try {
    await setMeta('localMutationAt', Date.now());
  } catch (_) {}
  try {
    const syncableTracks = state.tracks
      .filter((t) => !t.blob)
      .map(({ blob, ...rest }) => rest);
    const res = await fetch('/api/state', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        tracks: syncableTracks,
        crates: state.crates,
        settings: state.settings,
      }),
    });
    if (res.ok) {
      const data = await res.json();
      if (data.updatedAt) {
        state.lastServerUpdatedAt = data.updatedAt;
        try {
          await setMeta('localMutationAt', 0);
        } catch (_) {}
      }
    }
  } catch (_) {}
}

async function applyServerState(data) {
  if (!data || !data.updatedAt) return;
  state.lastServerUpdatedAt = data.updatedAt;

  if (Array.isArray(data.crates) && data.crates.length > 0) {
    state.crates = data.crates;
    for (const c of state.crates) await saveCrate(c);
  }
  if (Array.isArray(data.tracks) && data.tracks.length > 0) {
    const localBlobTracks = state.tracks.filter((t) => Boolean(t.blob));
    state.tracks = [...data.tracks, ...localBlobTracks];
    for (const t of state.tracks) {
      if (!t.blob) await saveTrack(t);
    }
    if (await refreshBlockedPresetsInState()) {
      await pushSharedState();
    }
  }
  if (data.settings) {
    const keepSessionPlayMode = state.sessionBooted ? state.settings.playMode : 'full';
    state.settings = { ...DEFAULT_SETTINGS, ...data.settings, partyName: LOCKED_PARTY_NAME, playMode: keepSessionPlayMode, fullAutoContinue: true };
    await saveSettings(state.settings);
  }
  renderAll();
}

function applyAvatarBox(el, avatarUrl, fallbackText = 'A') {
  if (!el) return;
  if (avatarUrl) {
    el.style.backgroundImage = `url(${avatarUrl})`;
    el.textContent = '';
  } else {
    el.style.backgroundImage = '';
    el.textContent = (fallbackText || 'A').trim().charAt(0).toUpperCase() || 'A';
  }
}

function resizeSquareImageFile(file, size = 160, quality = 0.82) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = () => {
      const img = new Image();
      img.onerror = reject;
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        const minDim = Math.min(img.width, img.height);
        const sx = (img.width - minDim) / 2;
        const sy = (img.height - minDim) / 2;
        ctx.drawImage(img, sx, sy, minDim, minDim, 0, 0, size, size);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function resizeAvatarFile(file) {
  return resizeSquareImageFile(file, 160, 0.82);
}

const editPlState = { crateId: '', trackIds: [] };
const coverRepairAttemptedCrates = new Set();

function getOrderedPlaylistTracks(crate) {
  if (!crate) return [];
  const raw = state.tracks.filter((t) => (t.crateIds || []).includes(crate.id));
  const order = Array.isArray(crate.trackIds) ? crate.trackIds : [];
  if (!order.length) return raw;
  const orderMap = new Map(order.map((id, i) => [id, i]));
  return [...raw].sort((a, b) => {
    const ia = orderMap.has(a.id) ? orderMap.get(a.id) : Number.MAX_SAFE_INTEGER;
    const ib = orderMap.has(b.id) ? orderMap.get(b.id) : Number.MAX_SAFE_INTEGER;
    return ia - ib;
  });
}

function setEditPlCoverPreview(url) {
  const el = $('editPlCoverPreview');
  if (!el) return;
  if (url) {
    el.style.backgroundImage = `url(${url})`;
    el.textContent = '';
  } else {
    el.style.backgroundImage = '';
    el.textContent = '🎵';
  }
}

function renderEditPlTracksList() {
  const list = $('editPlTracksList');
  if (!list) return;
  const tracksMap = new Map(state.tracks.map((t) => [t.id, t]));
  const items = editPlState.trackIds.map((id) => tracksMap.get(id)).filter(Boolean);
  editPlState.trackIds = items.map((t) => t.id);
  if ($('editPlSongsCount')) $('editPlSongsCount').textContent = String(items.length);
  list.innerHTML = '';
  if (!items.length) {
    list.innerHTML = '<div class="empty-inline" style="padding:10px;opacity:0.7;">No songs in this playlist yet.</div>';
    return;
  }
  const crate = state.crates.find((c) => c.id === editPlState.crateId);
  items.forEach((tr, idx) => {
    const row = document.createElement('div');
    row.className = 'edit-pl-track-row';
    const showThumb = tr.thumbnail && tr.thumbnail !== crate?.cover ? tr.thumbnail : '';
    row.innerHTML = `
      <div class="edit-pl-track-thumb"${showThumb ? ` style="background-image:url('${showThumb.replace(/'/g, '%27')}')"` : ''}>${showThumb ? '' : '🎵'}</div>
      <div class="edit-pl-track-info">
        <strong></strong>
        <span></span>
      </div>
      <div class="edit-pl-track-actions">
        <button type="button" class="edit-pl-mini-btn" data-act="up" title="Move up" ${idx === 0 ? 'disabled' : ''}>↑</button>
        <button type="button" class="edit-pl-mini-btn" data-act="down" title="Move down" ${idx === items.length - 1 ? 'disabled' : ''}>↓</button>
        <button type="button" class="edit-pl-mini-btn danger" data-act="remove" title="Remove from playlist">✕</button>
      </div>
    `;
    row.querySelector('.edit-pl-track-info strong').textContent = tr.title || 'Untitled';
    row.querySelector('.edit-pl-track-info span').textContent = tr.artist || 'Unknown artist';
    row.querySelector('[data-act="up"]').onclick = () => {
      if (idx <= 0) return;
      const arr = editPlState.trackIds;
      [arr[idx - 1], arr[idx]] = [arr[idx], arr[idx - 1]];
      renderEditPlTracksList();
    };
    row.querySelector('[data-act="down"]').onclick = () => {
      if (idx >= items.length - 1) return;
      const arr = editPlState.trackIds;
      [arr[idx], arr[idx + 1]] = [arr[idx + 1], arr[idx]];
      renderEditPlTracksList();
    };
    row.querySelector('[data-act="remove"]').onclick = () => {
      editPlState.trackIds.splice(idx, 1);
      renderEditPlTracksList();
    };
    list.appendChild(row);
  });
}

function openEditPlaylistModal(crateId) {
  const crate = state.crates.find((c) => c.id === crateId);
  if (!crate || crate.id === 'all') return;
  editPlState.crateId = crate.id;
  editPlState.trackIds = getOrderedPlaylistTracks(crate).map((t) => t.id);
  if ($('editPlNameInput')) $('editPlNameInput').value = crate.name || '';
  if ($('editPlDescInput')) $('editPlDescInput').value = crate.description || '';
  if ($('editPlCoverUrlInput')) $('editPlCoverUrlInput').value = crate.cover || '';
  setEditPlCoverPreview(crate.cover || '');
  renderEditPlTracksList();
  $('editPlaylistModal')?.showModal();
}

async function repairPlaylistTrackCovers(crate, tracksList, { silent = true, force = false } = {}) {
  if (!crate || !Array.isArray(tracksList) || !tracksList.length) return 0;
  const plCover = (crate.cover || '').trim();
  const candidates = tracksList.filter((t) => {
    const thumb = (t.thumbnail || '').trim();
    return !thumb || (plCover && thumb === plCover);
  });
  if (!candidates.length) return 0;
  const batchCap = force ? 180 : 120;
  const targets = candidates.slice(0, batchCap);
  let fixedCount = 0;

  for (let i = 0; i < targets.length; i += 30) {
    const slice = targets.slice(i, i + 30);
    try {
      const res = await fetch('/api/tracks/fix-covers', {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          items: slice.map((t) => ({
            id: t.id,
            title: t.title,
            artist: t.artist,
            excludeThumb: plCover,
          })),
        }),
      });
      if (!res.ok) continue;
      const data = await res.json();
      const map = new Map((data.results || []).map((r) => [r.id, (r.thumbnail || '').trim()]));
      for (const tr of slice) {
        const nextThumb = map.get(tr.id);
        if (nextThumb && nextThumb !== plCover && nextThumb !== tr.thumbnail) {
          tr.thumbnail = nextThumb;
          await saveTrack(tr);
          fixedCount += 1;
        }
      }
    } catch {
      // Ignore transient offline/rate failures
    }
  }

  if (fixedCount > 0) {
    await pushSharedState();
    renderCrates();
    renderTrackList();
    renderHomeDashboard();
    if (!silent) {
      showToast(`Fixed covers for ${fixedCount} song${fixedCount === 1 ? '' : 's'}!`);
    }
  }
  return fixedCount;
}

function autoRepairPlaylistTrackCovers(crate, tracksList) {
  if (!crate || crate.id === 'all' || coverRepairAttemptedCrates.has(crate.id)) return;
  const plCover = (crate.cover || '').trim();
  const brokenCount = tracksList.filter((t) => {
    const thumb = (t.thumbnail || '').trim();
    return !thumb || (plCover && thumb === plCover);
  }).length;
  if (brokenCount === 0) return;
  coverRepairAttemptedCrates.add(crate.id);
  repairPlaylistTrackCovers(crate, tracksList, { silent: true, force: false });
}

function renderAccountProfileUI() {
  const u = state.currentUser;
  if (!u) return;
  const name = u.displayName || u.username || 'User';
  state.avatarDraft = u.avatar || '';

  $('topUserName').textContent = name;
  $('madeForUserHeading').textContent = name;
  applyAvatarBox($('topUserAvatar'), u.avatar, name);
  applyAvatarBox($('acctAvatarPreview'), u.avatar, name);
  $('acctDisplayNameInput').value = name;
  $('acctBioInput').value = u.bio || '';
  $('acctIdBadge').textContent = u.accountId || 'PBA-1001';
  $('acctHandleBadge').textContent = `@${u.username}`;
}

async function pullSharedStateIfChanged() {
  if (!state.authToken) return;
  try {
    const res = await fetch(`/api/state?since=${state.lastServerUpdatedAt || 0}`, {
      headers: authHeaders(),
    });
    if (res.status === 401) {
      await handleSignOut(true);
      return;
    }
    if (!res.ok) return;
    const data = await res.json();
    if (data.changed && data.updatedAt > (state.lastServerUpdatedAt || 0)) {
      await applyServerState(data);
    }
  } catch (_) {}
}

function updateAuthScreenModeUI() {
  const locked = Boolean(state.ownerOnly);
  $('authTabsBar').hidden = locked;
  $('ownerLockNote').hidden = !locked;
  if (locked && state.authMode !== 'owner') {
    state.authMode = 'owner';
  }

  $('authTabOwner').classList.toggle('active', state.authMode === 'owner');
  $('authTabLogin').classList.toggle('active', state.authMode === 'login');
  $('authTabSignup').classList.toggle('active', state.authMode === 'signup');

  const isOwnerMode = state.authMode === 'owner';
  $('authUserField').hidden = isOwnerMode;
  $('authUsernameInput').required = !isOwnerMode;
  $('authPassLabel').textContent = isOwnerMode ? 'Owner Passcode' : 'Password';
  $('authPasswordInput').placeholder = isOwnerMode ? 'Enter Owner Passcode' : 'At least 6 characters';
  $('authSubmitBtn').textContent = isOwnerMode
    ? 'Unlock Owner Access'
    : (state.authMode === 'login' ? 'Sign In' : 'Create Account');
}

function showAuthScreen(errorMsg = '') {
  $('authScreen').hidden = false;
  $('appShell').hidden = true;
  if ($('topbarOwnerBtn')) $('topbarOwnerBtn').hidden = true;
  if ($('menuOwnerPanelBtn')) $('menuOwnerPanelBtn').hidden = true;
  updateAuthScreenModeUI();
  if (errorMsg) {
    $('authErrorMsg').textContent = errorMsg;
    $('authErrorMsg').hidden = false;
  } else {
    $('authErrorMsg').hidden = true;
  }
  hideStartupSplash();
}

function formatLastOnline(ts) {
  if (!ts) return 'Never online';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 90) return 'Online now';
  if (diffSec < 3600) return `Last online ${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `Last online ${Math.floor(diffSec / 3600)}h ago`;
  try {
    return `Last online ${new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`;
  } catch (_) {
    return '';
  }
}

async function loadOwnerAccounts(showToastOnRefresh = false) {
  if (state.currentUser?.role !== 'owner') return;
  const listEl = $('ownerAccountsList');
  if (listEl && (!listEl.children.length || showToastOnRefresh)) {
    listEl.innerHTML = skelOwnerRowsHtml(4);
    $('ownerAccountsBreakdown').textContent = 'Syncing Website & Android APK accounts...';
  }
  try {
    const res = await fetch('/api/accounts', { headers: authHeaders() });
    if (!res.ok) return;
    const data = await res.json();
    const accounts = Array.isArray(data.accounts) ? data.accounts : [];
    const total = Number(data.total ?? accounts.length) || 0;
    const webCount = accounts.filter((a) => (a.platform || 'web') === 'web').length;
    const apkCount = accounts.filter((a) => a.platform === 'apk').length;

    $('ownerTotalAccountsBadge').textContent = `${total} Total`;
    $('ownerAccountsBreakdown').textContent = `Website: ${webCount} • Android APK: ${apkCount}`;

    listEl.innerHTML = '';
    if (!accounts.length) {
      const empty = document.createElement('div');
      empty.className = 'owner-accounts-sub';
      empty.textContent = 'No registered accounts yet.';
      listEl.appendChild(empty);
    } else {
      for (const acc of accounts) {
        const row = document.createElement('div');
        row.className = 'owner-acct-row';
        const main = document.createElement('div');
        main.className = 'owner-acct-main';

        const nameEl = document.createElement('div');
        nameEl.className = 'owner-acct-name';
        nameEl.textContent = `${acc.displayName || acc.username} (@${acc.username})`;

        const dateStr = acc.createdAt ? new Date(acc.createdAt).toLocaleDateString() : '';
        const lastOnline = formatLastOnline(acc.lastSeenAt || acc.createdAt);
        const isOnlineNow = lastOnline === 'Online now';
        const metaEl = document.createElement('div');
        metaEl.className = 'owner-acct-meta';
        metaEl.innerHTML = `${escapeHtml(acc.accountId || '')}${dateStr ? ` • Joined ${escapeHtml(dateStr)}` : ''}<br><span class="owner-last-seen${isOnlineNow ? ' is-live' : ''}">${escapeHtml(lastOnline)}</span>`;
        main.append(nameEl, metaEl);

        const badges = document.createElement('div');
        badges.className = 'owner-acct-badges';
        const plat = document.createElement('span');
        const isApk = acc.platform === 'apk';
        plat.className = `owner-acct-pill${isApk ? ' is-apk' : ''}`;
        plat.textContent = isApk ? 'APK' : 'WEB';
        badges.appendChild(plat);

        if (acc.role === 'owner') {
          const rolePill = document.createElement('span');
          rolePill.className = 'owner-acct-pill is-owner';
          rolePill.textContent = 'OWNER';
          badges.appendChild(rolePill);
        } else if (acc.uid) {
          const delBtn = document.createElement('button');
          delBtn.type = 'button';
          delBtn.className = 'btn btn-danger owner-del-acct-btn';
          delBtn.textContent = 'Delete';
          delBtn.title = `Delete @${acc.username}`;
          delBtn.onclick = async () => {
            const ok = window.confirm(`Permanently delete @${acc.username}'s account, playlists, and login?`);
            if (!ok) return;
            delBtn.disabled = true;
            delBtn.textContent = '...';
            try {
              const dRes = await fetch('/api/owner/account/delete', {
                method: 'POST',
                headers: authHeaders({ 'Content-Type': 'application/json' }),
                body: JSON.stringify({ uid: acc.uid }),
              });
              const dData = await dRes.json().catch(() => ({}));
              if (!dRes.ok) {
                showToast(dData.error || 'Could not delete account');
                delBtn.disabled = false;
                delBtn.textContent = 'Delete';
                return;
              }
              showToast(`Deleted @${acc.username}`);
              loadOwnerAccounts(false);
            } catch (_) {
              showToast('Network error deleting account');
              delBtn.disabled = false;
              delBtn.textContent = 'Delete';
            }
          };
          badges.appendChild(delBtn);
        }

        row.append(main, badges);
        listEl.appendChild(row);
      }
    }
    if (showToastOnRefresh) showToast(`Synced ${total} account${total === 1 ? '' : 's'}`);
  } catch (_) {}
}

async function enterAppForUser(user, meta = {}) {
  const prevUser = localStorage.getItem(USER_KEY);
  if (prevUser && prevUser !== user.username) {
    await clearAllStores();
  }
  localStorage.setItem(USER_KEY, user.username);
  state.currentUser = user;
  if (typeof meta.ownerOnly === 'boolean') state.ownerOnly = meta.ownerOnly;
  if (meta.ownerKey) state.ownerKey = meta.ownerKey;
  if (meta.lanUrl) state.lanUrl = meta.lanUrl;
  state.lastServerUpdatedAt = 0;

  const isOwner = user.role === 'owner';
  $('accountUsernameLabel').textContent = isOwner ? 'Owner' : `@${user.username}`;
  if ($('topbarOwnerBtn')) $('topbarOwnerBtn').hidden = !isOwner;
  if ($('menuOwnerPanelBtn')) $('menuOwnerPanelBtn').hidden = !isOwner;
  if (isOwner) {
    $('ownerOnlyToggle').checked = Boolean(state.ownerOnly);
    if (state.ownerKey) $('ownerKeyInput').value = state.ownerKey;
    loadOwnerAccounts();
    $('deleteMyAccountBtn').disabled = true;
    $('deleteAccountHint').textContent = 'Owner account stays active to manage Website & APK accounts.';
  } else {
    $('ownerAccountsList').innerHTML = '';
    $('ownerTotalAccountsBadge').textContent = '0 Total';
    $('deleteMyAccountBtn').disabled = false;
    $('deleteAccountHint').textContent = 'Permanently delete your account, saved playlists, and login from Website & APK.';
  }

  $('authScreen').hidden = true;
  $('appShell').hidden = false;
  setCenterView('home');
  renderAccountProfileUI();
  renderHomeAndLibrarySkeletons();
  hideStartupSplash();

  state.settings = await getSettings();
  state.crates = await getAllCrates();
  state.tracks = await getAllTracks();
  state.tracks.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));

  if (state.tracks.length > 0 && state.crates.length > 0) {
    state.settings.playMode = 'full';
    state.settings.fullAutoContinue = true;
    renderAll();
  }

  const sameUser = !prevUser || prevUser === user.username;
  const localMutationAt = Number(await getMeta('localMutationAt')) || 0;
  let pulledFromServer = false;
  try {
    const res = await fetch('/api/state?since=0', { headers: authHeaders() });
    if (res.ok) {
      const data = await res.json();
      const hasServerTracks = data.updatedAt > 0 && Array.isArray(data.tracks) && data.tracks.length > 0;
      const localIsNewer = sameUser && state.tracks.length > 0 && (localMutationAt > (data.updatedAt || 0) || !hasServerTracks);
      if (localIsNewer) {
        await pushSharedState();
        pulledFromServer = true;
      } else if (hasServerTracks) {
        await applyServerState(data);
        pulledFromServer = true;
      }
    }
  } catch (_) {}

  if (!pulledFromServer) {
    if (sameUser && state.tracks.length > 0 && state.crates.length > 0) {
      await pushSharedState();
    } else {
      state.crates = [];
      state.tracks = [];
      state.settings = { ...DEFAULT_SETTINGS, partyName: LOCKED_PARTY_NAME };
      await seedPresets(true);
      await saveSettings(state.settings);
      await pushSharedState();
    }
  }

  state.settings.playMode = 'full';
  state.settings.fullAutoContinue = true;
  state.sessionBooted = true;
  renderAll();
  renderAccountProfileUI();
  clubViz.start();
  setTimeout(() => engine.warmUpYouTube(), 500);

  if (state.syncTimerId) clearInterval(state.syncTimerId);
  state.syncTimerId = setInterval(() => {
    if (!document.hidden) pullSharedStateIfChanged();
  }, 12000);
}

async function handleSignOut(expired = false) {
  if (state.syncTimerId) {
    clearInterval(state.syncTimerId);
    state.syncTimerId = null;
  }
  if (state.lastSnapshot?.activeTrack) {
    engine.decks.A && engine._stopDeckSource(engine.decks.A);
    engine.decks.B && engine._stopDeckSource(engine.decks.B);
  }
  try {
    if (state.authToken) {
      await fetch('/api/auth/logout', { method: 'POST', headers: authHeaders() });
    }
  } catch (_) {}

  state.authToken = '';
  state.currentUser = null;
  state.tracks = [];
  state.crates = [];
  state.manualQueueIds = [];
  state.historyIds = [];
  localStorage.removeItem(TOKEN_KEY);
  await clearAllStores();

  $('authPasswordInput').value = '';
  showAuthScreen(expired ? 'Session expired. Please sign in again.' : '');
}

function bindAuthEvents() {
  const setAuthMode = (mode) => {
    state.authMode = mode;
    updateAuthScreenModeUI();
    $('authErrorMsg').hidden = true;
  };

  $('authTabOwner').onclick = () => {
    setAuthMode(state.authMode === 'owner' && !state.ownerOnly ? 'login' : 'owner');
  };
  $('authTabLogin').onclick = () => setAuthMode('login');
  $('authTabSignup').onclick = () => setAuthMode('signup');

  $('authForm').onsubmit = async (e) => {
    e.preventDefault();
    const username = $('authUsernameInput').value.trim();
    const password = $('authPasswordInput').value;
    $('authErrorMsg').hidden = true;
    $('authSubmitBtn').disabled = true;

    try {
      let endpoint = '/api/auth/owner-key';
      let body = { ownerKey: password };
      if (state.authMode === 'login') {
        endpoint = '/api/auth/login';
        body = { username, password };
      } else if (state.authMode === 'signup') {
        endpoint = '/api/auth/signup';
        body = { username, password };
      }

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok || !data.token) {
        $('authErrorMsg').textContent = data.error || 'Access denied';
        $('authErrorMsg').hidden = false;
        return;
      }
      state.authToken = data.token;
      localStorage.setItem(TOKEN_KEY, data.token);
      await enterAppForUser(data.user, data);
      showToast(data.user.role === 'owner' ? 'Welcome back, Owner!' : `Welcome, @${data.user.username}!`);
    } catch (err) {
      $('authErrorMsg').textContent = 'Could not reach server. Please try again.';
      $('authErrorMsg').hidden = false;
    } finally {
      $('authSubmitBtn').disabled = false;
    }
  };
}

async function init() {
  setTimeout(hideStartupSplash, 2800);
  bindAuthEvents();
  bindEvents();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  const updateWebViewInset = () => {
    const isWebView = /;\s*wv\)/i.test(navigator.userAgent);
    const isEdgeToEdge = window.screen?.height && (window.screen.height - window.innerHeight) < 60;
    document.body.classList.toggle('wv-nav-inset', Boolean(isWebView && isEdgeToEdge));
  };
  updateWebViewInset();
  window.addEventListener('resize', updateWebViewInset);
  window.addEventListener('focus', pullSharedStateIfChanged);

  // 1. Check 1-tap Owner magic link (?owner=PASSCODE)
  const params = new URLSearchParams(window.location.search);
  const ownerParam = params.get('owner');
  if (ownerParam) {
    try {
      const res = await fetch('/api/auth/owner-key', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ownerKey: ownerParam }),
      });
      const data = await res.json();
      if (res.ok && data.token) {
        state.authToken = data.token;
        localStorage.setItem(TOKEN_KEY, data.token);
        window.history.replaceState({}, '', '/');
        await enterAppForUser(data.user, data);
        return;
      }
    } catch (_) {}
  }

  // 2. Check existing saved session token
  if (state.authToken) {
    try {
      const res = await fetch('/api/me', { headers: authHeaders() });
      if (res.ok) {
        const data = await res.json();
        if (data.user) {
          await enterAppForUser(data.user, data);
          return;
        }
      }
    } catch (_) {}
    state.authToken = '';
    localStorage.removeItem(TOKEN_KEY);
  }

  // 3. Check public auth info (private lock status) before showing Sign In / Sign Up
  try {
    const infoRes = await fetch('/api/auth/info');
    if (infoRes.ok) {
      const info = await infoRes.json();
      state.ownerOnly = Boolean(info.ownerOnly);
    }
  } catch (_) {}

  showAuthScreen();
}

init();
