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
  const [lyricsCandidates, audioCandidates] = await Promise.all([
    fetchLyricsCandidates(q),
    searchMusicCandidates(q),
  ]);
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
