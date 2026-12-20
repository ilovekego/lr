// Joint audio+lyrics candidate scoring.
//
// The old flow picked ONE lyrics entry first (result[0] from a search API),
// then forced the audio to match that entry's duration. LRCLIB holds many
// entries per song (album cut, music-video cut, extended, re-uploads) with
// different intro offsets, so a single arbitrary entry is often timed
// against a different recording than the audio that gets downloaded.
//
// Instead: collect ALL synced-lyrics candidates and ALL audio candidates,
// then score every (lyrics, audio) pair and take the best pair. Duration
// agreement, version-tag agreement (extended/live/music-video/...), title
// and artist agreement, and "canonical duration" clustering (the duration
// most candidates agree on is usually the real release) all count.

const VERSION_TAGS = [
  "extended",
  "music video",
  "live",
  "remix",
  "refix",
  "bass boosted",
  "8d",
  "mashup",
  "tribute",
  "spedup",
  "slowed",
  "reverb",
  "sped up",
  "nightcore",
  "karaoke",
  "instrumental",
  "cover",
  "acoustic",
  "radio edit",
  "visualiser",
  "visualizer",
];

export function normalizeText(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function versionTags(text) {
  const haystack = ` ${normalizeText(text)} `;
  return VERSION_TAGS.filter((tag) => haystack.includes(` ${tag} `) || haystack.includes(` ${tag}`));
}

function tokenSet(text) {
  return new Set(normalizeText(text).split(" ").filter((t) => t.length > 1));
}

function overlapRatio(a, b) {
  const setA = tokenSet(a);
  const setB = tokenSet(b);
  if (!setA.size || !setB.size) return 0;
  let hits = 0;
  for (const token of setA) if (setB.has(token)) hits += 1;
  return hits / Math.max(setA.size, setB.size);
}

// How many candidates share (approximately) this duration? The modal
// duration is usually the canonical release; one-off durations are
// usually a different cut (extended, video intro, re-upload padding).
function clusterSupport(durationSec, allDurations) {
  if (!durationSec) return 0;
  return allDurations.filter((d) => d && Math.abs(d - durationSec) <= 2).length;
}

export function scoreSyncPair(lyrics, audio, query, context = {}) {
  const lyricsDur = Number(lyrics?.durationSec) || 0;
  const audioDur = Number(audio?.durationSec) || 0;
  const q = normalizeText(query);

  let score = 0;
  const reasons = [];

  // 1. Duration agreement is the strongest sync signal.
  let durationDiffSec = null;
  if (lyricsDur && audioDur) {
    durationDiffSec = Math.abs(lyricsDur - audioDur);
    score += durationDiffSec * 40;
    if (durationDiffSec > 5) score += 600;
    if (durationDiffSec > 15) score += 2000;
    reasons.push(`durationDiff=${durationDiffSec.toFixed(1)}s`);
  } else {
    score += 500;
    reasons.push("duration unknown");
  }

  // 2. Version tags must agree between the lyrics entry and the audio.
  //    "EXTENDED" lyrics over the normal audio (or vice versa) is a
  //    classic seconds-off bug. Matching tags are fine (music-video
  //    lyrics over that same music video sync perfectly).
  const lyricsTags = versionTags(`${lyrics?.trackName || ""} ${lyrics?.albumName || ""}`);
  const audioTags = versionTags(audio?.title || "");
  for (const tag of VERSION_TAGS) {
    const inLyrics = lyricsTags.includes(tag);
    const inAudio = audioTags.includes(tag);
    if (inLyrics !== inAudio && !q.includes(tag)) {
      score += 350;
      reasons.push(`version mismatch: ${tag}`);
    }
  }

  // 3. Prefer the canonical duration cluster on both sides.
  const lyricsSupport = clusterSupport(lyricsDur, context.lyricsDurations || []);
  const audioSupport = clusterSupport(audioDur, context.audioDurations || []);
  score -= Math.min(lyricsSupport, 8) * 45;
  score -= Math.min(audioSupport, 8) * 45;
  reasons.push(`cluster lyrics=${lyricsSupport} audio=${audioSupport}`);

  // 4. Title / artist agreement with the query and with each other.
  const titleOverlap = overlapRatio(lyrics?.trackName, audio?.title);
  score -= titleOverlap * 200;
  const artistOverlap = Math.max(
    overlapRatio(lyrics?.artistName, query),
    overlapRatio(lyrics?.artistName, audio?.artist)
  );
  score -= artistOverlap * 200;
  if (artistOverlap === 0) {
    score += 300;
    reasons.push("artist mismatch");
  }

  // 5. Audio source quality: official audio / Topic uploads start at the
  //    true song start. Lyric re-uploads often have padded intros.
  const audioTitle = normalizeText(audio?.title);
  const audioAuthor = normalizeText(audio?.artist);
  if (audioAuthor.includes("topic")) score -= 250;
  if (audioTitle.includes("official audio")) score -= 250;
  else if (audioTitle.includes("audio")) score -= 100;
  if (audioTitle.includes("lyric") && !audioTags.includes("music video")) score += 120;

  return { score, durationDiffSec, reasons };
}

export function pickBestSyncPair(lyricsCandidates, audioCandidates, query, options = {}) {
  const synced = (lyricsCandidates || []).filter((c) => c.hasSyncedTimestamps);
  const audios = (audioCandidates || []).filter(
    (a) => Number(a?.durationSec) > 0 && Number(a?.durationSec) <= 900
  );
  if (!synced.length || !audios.length) return null;

  const context = {
    lyricsDurations: synced.map((c) => Number(c.durationSec) || 0),
    audioDurations: audios.map((a) => Number(a.durationSec) || 0),
  };

  let best = null;
  for (const lyrics of synced) {
    for (const audio of audios) {
      let { score, durationDiffSec, reasons } = scoreSyncPair(lyrics, audio, query, context);
      // When phrase-query expansion fired, audio titles overwhelmingly
      // point at the canonical song; a cover echoing the query phrase
      // must not outscore it on duration alone.
      if (options.preferredGuess) {
        if (lyricsCoverGuess([lyrics], options.preferredGuess)) {
          score -= 700;
          reasons = [...reasons, "canonical guess match"];
        } else {
          score += 700;
          reasons = [...reasons, "not canonical guess"];
        }
      }
      if (!best || score < best.score) {
        best = { lyrics, audio, score, durationDiffSec, reasons };
      }
    }
  }
  return best;
}

// A loose lyric-phrase query ("we live we love we lie") can resolve in
// LRCLIB to a cover whose title echoes the phrase, while the audio results
// clearly point at the real song ("Alan Walker - The Spectre" x8). Derive
// canonical "Artist - Title" guesses from repeated audio titles so the
// caller can pull that song's synced lyrics into the candidate pool.
export function deriveCanonicalGuesses(audioCandidates, limit = 3) {
  const counts = new Map();
  for (const a of audioCandidates || []) {
    const m = String(a?.title || "").match(/^(.{2,40}?)\s*[-–]\s*(.{2,60}?)(?:\s*\(|\s*\[|$)/);
    if (!m) continue;
    const artist = m[1].trim();
    const title = m[2].trim();
    const key = `${artist} - ${title}`;
    const entry = counts.get(key) || { artist, title, query: key, count: 0 };
    entry.count += 1;
    counts.set(key, entry);
  }
  return [...counts.values()].sort((a, b) => b.count - a.count).slice(0, limit);
}

// True when some synced lyrics candidate already is the guessed song, so
// no extra LRCLIB lookup is needed (normal "Song by Artist" searches).
export function lyricsCoverGuess(lyricsCandidates, guess) {
  return (lyricsCandidates || []).some(
    (c) =>
      c.hasSyncedTimestamps &&
      overlapRatio(guess.artist, c.artistName) >= 0.5 &&
      overlapRatio(guess.title, c.trackName) >= 0.5
  );
}
