/**
 * Pre-curated Language & Genre Starter Crates (Haryanvi, Hindi, Punjabi, English).
 * No file upload required — ready for instant Auto-DJ Mix or Full Song playback.
 */

function makeGroovePeaks(seed, energy) {
  const base = energy === 'banger' ? 0.42 : energy === 'peak' ? 0.34 : 0.26;
  const amp = energy === 'banger' ? 0.56 : energy === 'peak' ? 0.52 : 0.44;
  return Array.from({ length: 220 }, (_, i) => {
    const ratio = i / 220;
    const introDip = ratio < 0.14 ? 0.55 : ratio > 0.88 ? 0.6 : 1.0;
    const hookBoost = ratio >= 0.22 && ratio <= 0.72 ? 1.15 : 0.92;
    const val = base + amp * Math.abs(Math.sin(i * 0.37 + seed) * Math.cos(i * 0.13 + seed * 0.7));
    return Number(Math.min(1, val * introDip * hookBoost).toFixed(3));
  });
}

export const PRESET_CRATES = [
  { id: 'crate_haryanvi', name: '🔥 Haryanvi' },
  { id: 'crate_hindi', name: '🎬 Hindi' },
  { id: 'crate_punjabi', name: '🚜 Punjabi' },
  { id: 'crate_english', name: '⚡ English' },
];

const RAW_PRESETS = [
  // Haryanvi
  { id: 'hy_russian_bandana', crate: 'crate_haryanvi', title: 'Russian Bandana', artist: 'Dhanda Nyoliwala', videoId: 'JZJ8LLdFtE8', duration: 199, bpm: 132, energy: 'banger', hookStart: 38, hookEnd: 78, seed: 1.1 },
  { id: 'hy_2_khatole', crate: 'crate_haryanvi', title: '2 Khatole', artist: 'Masoom Sharma', videoId: 'mZccSYz2J1M', duration: 147, bpm: 128, energy: 'banger', hookStart: 32, hookEnd: 70, seed: 2.3 },
  { id: 'hy_raat_ke_shikari', crate: 'crate_haryanvi', title: 'Raat Ke Shikari', artist: 'Masoom Sharma', videoId: 'SBfjg2VDqXw', duration: 211, bpm: 126, energy: 'banger', hookStart: 36, hookEnd: 74, seed: 3.4 },
  { id: 'hy_teri_aakhya_ka_yo_kajal', crate: 'crate_haryanvi', title: 'Teri Aakhya Ka Yo Kajal', artist: 'Sapna Choudhary', videoId: 'GftlBD-Apu8', duration: 270, bpm: 122, energy: 'peak', hookStart: 42, hookEnd: 82, seed: 4.2 },
  { id: 'hy_loot_liya', crate: 'crate_haryanvi', title: 'Loot Liya', artist: 'Khasa Aala Chahar', videoId: 'AMQIiEea12A', duration: 245, bpm: 118, energy: 'peak', hookStart: 40, hookEnd: 78, seed: 5.5 },
  { id: 'hy_jug_jug_jeeve', crate: 'crate_haryanvi', title: 'Jug Jug Jeeve', artist: 'Gulzaar Chhaniwala', videoId: 'wHOOuVmOTvw', duration: 351, bpm: 120, energy: 'peak', hookStart: 44, hookEnd: 84, seed: 6.1 },
  { id: 'hy_desi_desi', crate: 'crate_haryanvi', title: 'Desi Desi Na Bolya Kar', artist: 'Raju Punjabi & KD', videoId: 'NCc0vovj7KM', duration: 318, bpm: 124, energy: 'peak', hookStart: 48, hookEnd: 88, seed: 7.7 },
  { id: 'hy_gypsy', crate: 'crate_haryanvi', title: 'Gypsy', artist: 'GD Kaur & Pranjal Dahiya', videoId: 'Yoe784__wDs', duration: 164, bpm: 112, energy: 'warmup', hookStart: 28, hookEnd: 65, seed: 8.3 },
  { id: 'hy_ram_ram', crate: 'crate_haryanvi', title: 'Ram Ram', artist: 'MC Square', videoId: 'cHZeCjnvyoo', duration: 229, bpm: 108, energy: 'warmup', hookStart: 35, hookEnd: 72, seed: 9.0 },
  { id: 'hy_kaleshi_chori', crate: 'crate_haryanvi', title: 'Kaleshi Chori', artist: 'DG Immortals & Pranjal Dahiya', videoId: 'Elh0_Jx2gLQ', duration: 176, bpm: 124, energy: 'peak', hookStart: 34, hookEnd: 72, seed: 10.4 },

  // Hindi / Bollywood
  { id: 'hi_tauba_tauba', crate: 'crate_hindi', title: 'Tauba Tauba', artist: 'Karan Aujla', videoId: 'LK7-_dgAVQE', duration: 222, bpm: 122, energy: 'banger', hookStart: 42, hookEnd: 82, seed: 11.2 },
  { id: 'hi_aaj_ki_raat', crate: 'crate_hindi', title: 'Aaj Ki Raat', artist: 'Sachin-Jigar & Madhubanti Bagchi', videoId: 'roz9sXFkTuE', duration: 183, bpm: 120, energy: 'peak', hookStart: 36, hookEnd: 76, seed: 12.1 },
  { id: 'hi_kala_chashma', crate: 'crate_hindi', title: 'Kala Chashma', artist: 'Badshah & Neha Kakkar', videoId: 'k4yXQkG2s1E', duration: 174, bpm: 128, energy: 'banger', hookStart: 34, hookEnd: 72, seed: 13.4 },
  { id: 'hi_badtameez_dil', crate: 'crate_hindi', title: 'Badtameez Dil', artist: 'Benny Dayal & Pritam', videoId: 'U49IIBzYaHY', duration: 275, bpm: 132, energy: 'banger', hookStart: 48, hookEnd: 90, seed: 14.5 },
  { id: 'hi_kar_gayi_chull', crate: 'crate_hindi', title: 'Kar Gayi Chull', artist: 'Badshah & Fazilpuria', videoId: '-lNJxBFjfnw', duration: 188, bpm: 124, energy: 'peak', hookStart: 28, hookEnd: 68, seed: 15.3 },
  { id: 'hi_apna_bana_le', crate: 'crate_hindi', title: 'Apna Bana Le', artist: 'Arijit Singh & Sachin-Jigar', videoId: 'UEvOsQBu1jY', duration: 205, bpm: 96, energy: 'warmup', hookStart: 40, hookEnd: 80, seed: 16.0 },

  // Punjabi
  { id: 'pa_softly', crate: 'crate_punjabi', title: 'Softly', artist: 'Karan Aujla & Ikky', videoId: 'KJhWxSU9Nzw', duration: 156, bpm: 110, energy: 'peak', hookStart: 32, hookEnd: 72, seed: 17.2 },
  { id: 'pa_295', crate: 'crate_punjabi', title: '295', artist: 'Sidhu Moose Wala', videoId: 'C9OmyNRyz4E', duration: 357, bpm: 102, energy: 'warmup', hookStart: 50, hookEnd: 92, seed: 18.6 },
  { id: 'pa_hass_hass', crate: 'crate_punjabi', title: 'Hass Hass', artist: 'Diljit Dosanjh & Sia', videoId: 'sXqk_2qZtlw', duration: 170, bpm: 124, energy: 'banger', hookStart: 28, hookEnd: 66, seed: 19.4 },
  { id: 'pa_excuses', crate: 'crate_punjabi', title: 'Excuses', artist: 'AP Dhillon & Gurinder Gill', videoId: 'Q_TQXNujL4Y', duration: 179, bpm: 98, energy: 'warmup', hookStart: 34, hookEnd: 72, seed: 20.1 },
  { id: 'pa_lover', crate: 'crate_punjabi', title: 'Lover', artist: 'Diljit Dosanjh', videoId: 'BRL86P7klx4', duration: 188, bpm: 118, energy: 'peak', hookStart: 36, hookEnd: 76, seed: 21.8 },

  // English
  { id: 'en_blinding_lights', crate: 'crate_english', title: 'Blinding Lights', artist: 'The Weeknd', videoId: 'ttx8nQirwcY', duration: 200, bpm: 171, energy: 'banger', hookStart: 38, hookEnd: 78, seed: 22.3 },
  { id: 'en_titanium', crate: 'crate_english', title: 'Titanium', artist: 'David Guetta ft. Sia', videoId: 'vVN2CjEVk9A', duration: 279, bpm: 126, energy: 'banger', hookStart: 45, hookEnd: 85, seed: 23.7 },
  { id: 'en_starboy', crate: 'crate_english', title: 'Starboy', artist: 'The Weeknd & Daft Punk', videoId: 'we9BdAK2GK8', duration: 234, bpm: 186, energy: 'peak', hookStart: 42, hookEnd: 82, seed: 24.1 },
  { id: 'en_dont_start_now', crate: 'crate_english', title: "Don't Start Now", artist: 'Dua Lipa', videoId: '1y8WnfmjbTw', duration: 186, bpm: 124, energy: 'peak', hookStart: 34, hookEnd: 72, seed: 25.4 },
  { id: 'en_levels', crate: 'crate_english', title: 'Levels', artist: 'Avicii', videoId: 'g0n9PLMYAQg', duration: 231, bpm: 126, energy: 'banger', hookStart: 44, hookEnd: 84, seed: 26.9 },
];

export const ALL_PRESET_TRACKS = RAW_PRESETS.map((item, idx) => ({
  id: item.id,
  title: item.title,
  artist: item.artist,
  duration: item.duration,
  bpm: item.bpm,
  energy: item.energy,
  hookStart: item.hookStart,
  hookEnd: item.hookEnd,
  customHook: true,
  playFullDefault: false,
  peaks: makeGroovePeaks(item.seed, item.energy),
  crateIds: [item.crate],
  sourceType: 'youtube',
  videoId: item.videoId,
  thumbnail: `https://i.ytimg.com/vi/${item.videoId}/hqdefault.jpg`,
  addedAt: Date.now() - idx * 1000,
}));

export const HARYANVI_PRESET_TRACKS = ALL_PRESET_TRACKS;
