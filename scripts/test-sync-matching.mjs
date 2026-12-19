// Live check of the joint sync matcher against known out-of-sync songs.
// Usage: node scripts/test-sync-matching.mjs [query ...]
import { fetchLyricsCandidates } from "../lyricsService.js";
import { searchMusicCandidates } from "../musicService.js";
import { pickBestSyncPair } from "../syncMatcher.js";

const queries = process.argv.slice(2).length
  ? process.argv.slice(2)
  : [
      "Balalu by Wakadinali",
      "The Spectre by Alan Walker",
      "Industry Baby by Lil Nas X",
      "God's Plan by Drake",
    ];

for (const q of queries) {
  const [lyricsCandidates, rawAudioCandidates] = await Promise.all([
    fetchLyricsCandidates(q),
    searchMusicCandidates(q),
  ]);
  // Also search audio by the canonical track/artist LRCLIB resolved,
  // so a loose user query ("we live we love we lie") cannot drag the
  // matcher to a refix/re-upload that merely echoes the query words.
  const canonical = lyricsCandidates.find((c) => c.hasSyncedTimestamps);
  const canonicalQuery = canonical
    ? `${canonical.artistName} ${canonical.trackName}`
    : null;
  const canonicalAudio =
    canonicalQuery && canonicalQuery.toLowerCase() !== q.toLowerCase()
      ? await searchMusicCandidates(canonicalQuery)
      : [];
  const audioByUrl = new Map();
  for (const a of [...rawAudioCandidates, ...canonicalAudio]) {
    const key = a.watchUrl || a.id;
    if (key && !audioByUrl.has(key)) audioByUrl.set(key, a);
  }
  const audioCandidates = [...audioByUrl.values()];
  const synced = lyricsCandidates.filter((c) => c.hasSyncedTimestamps);
  const pair = pickBestSyncPair(lyricsCandidates, audioCandidates, q);
  console.log(`\n=== ${q}`);
  console.log(
    `lyrics candidates: ${lyricsCandidates.length} (${synced.length} synced), audio candidates: ${audioCandidates.length}`
  );
  if (!pair) {
    console.log("NO PAIR (no synced lyrics or no audio)");
    continue;
  }
  const firstCue = pair.lyrics.cues[0];
  console.log(
    `lyrics: #${pair.lyrics.id} "${pair.lyrics.artistName} - ${pair.lyrics.trackName}" ${pair.lyrics.durationSec}s firstCue=${firstCue ? (firstCue.startMs / 1000).toFixed(2) : "?"}s`
  );
  console.log(`audio:  "${pair.audio.title}" (${pair.audio.artist}) ${pair.audio.durationSec}s`);
  console.log(
    `diff=${pair.durationDiffSec}s score=${Math.round(pair.score)} [${pair.reasons.join("; ")}]`
  );
}
