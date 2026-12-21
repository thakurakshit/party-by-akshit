/**
 * Persistent IndexedDB storage for custom tracks (including audio blobs),
 * user playlists/crates, and customizable DJ booth settings.
 */

const DB_NAME = 'naux_custom_dj_v1';
const DB_VERSION = 1;

export const DEFAULT_SETTINGS = {
  partyName: 'PARTY BY AKSHIT',
  theme: 'cyber-neon',
  accentColor: '',
  visualizerStyle: 'bars',
  playMode: 'hook', // 'hook' (Option 1: Auto-DJ Mix) | 'full' (Option 2: Play Full Music by Your Will)
  fullAutoContinue: false, // In 'full' mode: false = play chosen song & stop, true = continue to next full song
  hookDuration: 35,
  crossfadeSec: 6,
  transitionStyle: 'bass-swap', // 'bass-swap' | 'crossfade' | 'filter-sweep' | 'echo-drop' | 'hard-cut'
  energyFilter: 'all', // 'all' | 'warmup' | 'peak' | 'banger' | 'journey'
  bpmMatch: true,
  shuffle: true,
  masterVolume: 0.9,
  activeCrateId: 'crate_haryanvi',
  streamSource: 'jiosaavn',
};

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('tracks')) {
        db.createObjectStore('tracks', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('crates')) {
        db.createObjectStore('crates', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function txPromise(storeName, mode, fn) {
  return openDB().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    const req = fn(store);
    tx.oncomplete = () => resolve(req ? req.result : undefined);
    tx.onerror = () => reject(tx.error || req?.error);
  }));
}

export function getAllTracks() {
  return txPromise('tracks', 'readonly', (s) => s.getAll());
}

export function saveTrack(track) {
  return txPromise('tracks', 'readwrite', (s) => s.put(track));
}

export function deleteTrackById(id) {
  return txPromise('tracks', 'readwrite', (s) => s.delete(id));
}

export function getAllCrates() {
  return txPromise('crates', 'readonly', (s) => s.getAll());
}

export function saveCrate(crate) {
  return txPromise('crates', 'readwrite', (s) => s.put(crate));
}

export function deleteCrateById(id) {
  return txPromise('crates', 'readwrite', (s) => s.delete(id));
}

export async function clearAllStores() {
  await txPromise('tracks', 'readwrite', (s) => s.clear());
  await txPromise('crates', 'readwrite', (s) => s.clear());
  await txPromise('meta', 'readwrite', (s) => s.clear());
}

export async function getMeta(key) {
  const rec = await txPromise('meta', 'readonly', (s) => s.get(key));
  return rec ? rec.value : null;
}

export function setMeta(key, value) {
  return txPromise('meta', 'readwrite', (s) => s.put({ key, value }));
}

export async function getSettings() {
  const saved = await getMeta('settings');
  return { ...DEFAULT_SETTINGS, ...(saved || {}) };
}

export function saveSettings(settings) {
  return setMeta('settings', settings);
}
