import { fetchSongLyrics } from "./lyricsService.js";
import { renderCodeEditorLyricVideo } from "./videoRenderer.js";

async function main() {
  console.log("Fetching lyrics...");
  const data = await fetchSongLyrics("Alan Walker Faded");
  if (!data.found) throw new Error("Lyrics not found");

  console.log(`Found ${data.cues.length} cues. Starting render...`);

  const result = await renderCodeEditorLyricVideo({
    cues: data.cues,
    track: data.track,
    audioPath: "./audio/faded.mp3",
    outputPath: "./out/faded-code-lyrics.mp4",
    durationSec: 15, // quick test (covers intro + first lyric at 11s)
    fps: 15,
  });

  console.log("Rendered video:", result);
}

main().catch(console.error);