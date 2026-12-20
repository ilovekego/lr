import express from "express";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fetchSongLyrics, fetchLyricsCandidates } from "./lyricsService.js";
import {
  pickBestSyncPair,
  deriveCanonicalGuesses,
  lyricsCoverGuess,
} from "./syncMatcher.js";
import {
  searchMusicTrack,
  searchMusicCandidates,
  resolveAudioDownloadUrl,
  downloadAudioToFile,
} from "./musicService.js";
import { renderCodeEditorLyricVideo } from "./videoRenderer.js";
import { getTheme, THEME_CATALOG, renderThemeLyricVideo } from "./themeRenderer.js";

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static(path.resolve("./public")));

// In-memory job tracker for background video renders
const jobs = new Map();

app.get("/api/lyrics", async (req, res) => {
  const q = String(req.query.q || "").trim();
  console.log("[/api/lyrics] query:", q);

  if (!q) {
    return res.status(400).json({ error: "Missing required query parameter: q" });
  }

  try {
    const data = await fetchSongLyrics(q);
    console.log("[/api/lyrics] found:", data.found, "cues:", data.cues?.length || 0);

    if (!data.found || !data.hasSyncedTimestamps) {
      return res.status(404).json({
        error: `No synced lyrics found for "${q}". Try searching "Song by Artist", or pick another song.`,
        query: q,
      });
    }
    return res.json(data);
  } catch (err) {
    console.error("[/api/lyrics] error:", err);
    return res.status(502).json({ error: err.message });
  }
});

app.get("/api/music/search", async (req, res) => {
  const q = String(req.query.q || "").trim();
  const durationSec = req.query.durationSec ? Number(req.query.durationSec) : null;

  if (!q) {
    return res.status(400).json({ error: "Missing required query parameter: q" });
  }

  try {
    const data = await searchMusicTrack(q, durationSec);
    return res.json(data);
  } catch (err) {
    console.error("[/api/music/search] error:", err);
    return res.status(502).json({ error: err.message });
  }
});

app.get("/api/themes", (_req, res) => {
  return res.json({ themes: THEME_CATALOG });
});

app.post("/api/render", (req, res) => {
  const q = String(req.body?.q || req.query?.q || "").trim();
  const fps = Math.min(30, Math.max(10, Number(req.body?.fps) || 15));
  const quality = String(req.body?.quality || "128");
  const durationSec = req.body?.durationSec ? Number(req.body.durationSec) : null;
  const offsetMs = Number(req.body?.offsetMs) || 0;
  const theme = String(req.body?.theme || "code-editor");
  const startSecRaw = req.body?.startSec ?? req.body?.start ?? req.body?.trimStartSec;
  const endSecRaw = req.body?.endSec ?? req.body?.end ?? req.body?.trimEndSec;
  const startSec = startSecRaw === undefined || startSecRaw === null || startSecRaw === ""
    ? 0
    : Number(startSecRaw);
  const endSec = endSecRaw === undefined || endSecRaw === null || endSecRaw === ""
    ? null
    : Number(endSecRaw);

  if (!q) {
    return res.status(400).json({ error: "Missing song query 'q'" });
  }
  if (!Number.isFinite(startSec) || startSec < 0) {
    return res.status(400).json({ error: "startSec must be a non-negative number" });
  }
  if (endSec !== null && (!Number.isFinite(endSec) || endSec <= startSec)) {
    return res.status(400).json({ error: "endSec must be greater than startSec" });
  }
  if (!THEME_CATALOG.some((item) => item.id === theme)) {
    return res.status(400).json({ error: `Unknown theme '${theme}'`, themes: THEME_CATALOG.map((item) => item.id) });
  }

  const jobId = crypto.randomUUID();
  const job = {
    jobId,
    query: q,
    offsetMs,
    startSec,
    endSec,
    theme,
    status: "queued",
    createdAt: new Date().toISOString(),
    syncWarning: null,
    track: null,
    outputPath: null,
    meta: null,
    error: null,
  };
  jobs.set(jobId, job);

  // Return 202 immediately so long FFmpeg renders never time out HTTP clients
  res.status(202).json({
    jobId,
    status: job.status,
    offsetMs,
    startSec,
    endSec,
    theme,
    statusUrl: `/api/jobs/${jobId}`,
    videoUrl: `/api/jobs/${jobId}/video`,
  });

  (async () => {
    const tmpAudio = path.resolve("./tmp", `${jobId}.mp3`);
    const outVideo = path.resolve("./out", `${jobId}.mp4`);

    try {
      job.status = "fetching";
      // Joint matching: score every (synced lyrics, audio) pair instead of
      // taking one lyrics entry and forcing audio to fit it. LRCLIB holds
      // many entries per song with different intro offsets; the pair that
      // agrees on duration + version is the one that syncs.
      let [lyricsCandidates, rawAudioCandidates] = await Promise.all([
        fetchLyricsCandidates(q),
        searchMusicCandidates(q),
      ]);
      // Loose lyric-phrase queries can resolve in LRCLIB to a cover echoing
      // the phrase ("we live we love we lie" -> Jackson Lewis) while the
      // audio results point at the real song. When a canonical
      // "Artist - Title" repeats across audio titles but no synced lyrics
      // candidate is that song, pull its lyrics into the pool too.
      const guesses = deriveCanonicalGuesses(rawAudioCandidates);
      const topGuess = guesses[0];
      let expansionGuess = null;
      if (topGuess && topGuess.count >= 3 && !lyricsCoverGuess(lyricsCandidates, topGuess)) {
        const seenIds = new Set(lyricsCandidates.map((c) => c.id));
        for (const guess of guesses) {
          const extra = await fetchLyricsCandidates(guess.query);
          for (const c of extra) {
            if (!seenIds.has(c.id)) {
              seenIds.add(c.id);
              lyricsCandidates.push(c);
            }
          }
        }
        expansionGuess = topGuess;
        console.log(
          `[job ${jobId}] phrase-query expansion via "${topGuess.query}" (x${topGuess.count}): lyrics pool now ${lyricsCandidates.length}`
        );
      }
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
      const pair = pickBestSyncPair(lyricsCandidates, audioCandidates, q, {
        preferredGuess: expansionGuess,
      });

      let lyricsData;
      let musicData;
      if (pair) {
        console.log(
          `[job ${jobId}] sync pair: lyrics #${pair.lyrics.id} "${pair.lyrics.artistName} - ${pair.lyrics.trackName}" (${pair.lyrics.durationSec}s) + audio "${pair.audio.title}" (${pair.audio.durationSec}s) diff=${pair.durationDiffSec}s score=${Math.round(pair.score)} [${pair.reasons.join("; ")}]`
        );
        lyricsData = {
          found: true,
          hasSyncedTimestamps: true,
          track: {
            id: pair.lyrics.id,
            trackName: pair.lyrics.trackName,
            artistName: pair.lyrics.artistName,
            albumName: pair.lyrics.albumName,
            durationSec: pair.lyrics.durationSec,
          },
          cues: pair.lyrics.cues,
        };
        musicData = {
          found: true,
          exactMatch: pair.durationDiffSec !== null && pair.durationDiffSec <= 5,
          durationDiffSec: pair.durationDiffSec,
          syncWarning:
            pair.durationDiffSec !== null && pair.durationDiffSec > 5
              ? `Duration mismatch: audio ${pair.audio.durationSec}s vs lyrics ${pair.lyrics.durationSec}s (${pair.durationDiffSec}s diff)`
              : null,
          track: pair.audio,
        };
      } else {
        // LRCLIB-only by design: without time-synced lyrics we cannot sync,
        // so tell the user plainly instead of rendering estimated timing.
        throw new Error(
          `No synced lyrics found for "${q}". Try searching "Song by Artist", or pick another song.`
        );
      }

      const rawLastCueEndSec =
        Array.isArray(lyricsData.cues) && lyricsData.cues.length > 0
          ? Math.ceil(lyricsData.cues[lyricsData.cues.length - 1].endMs / 1000)
          : null;
      const lastCueEndSec = rawLastCueEndSec ? rawLastCueEndSec + 15 : null;
      const trackDur = Number(lyricsData.track?.durationSec) || null;
      const referenceDurationSec =
        trackDur && lastCueEndSec && Math.abs(trackDur - lastCueEndSec) > 45
          ? lastCueEndSec
          : trackDur || lastCueEndSec;

      const lyricsTitle =
        lyricsData.track?.title || lyricsData.track?.trackName || lyricsData.track?.name || q;
      const lyricsArtist = lyricsData.track?.artist || lyricsData.track?.artistName || "unknown";
      console.log(
        `[job ${jobId}] lyrics loaded: "${lyricsArtist} - ${lyricsTitle}" | cues=${lyricsData.cues?.length || 0} | trackDur=${lyricsData.track?.durationSec ?? "n/a"}s | lastCueEnd=${lastCueEndSec ?? "n/a"}s | refDur=${referenceDurationSec ?? "n/a"}s`
      );

      if (!musicData) {
        musicData = await searchMusicTrack(q, referenceDurationSec, {
          maxDiffSec: 5,
          strict: true,
        });
      }
      if (!musicData.found || !musicData.track?.watchUrl) {
        throw new Error(
          musicData.syncWarning || `No matching music track found for "${q}"`
        );
      }

      job.syncWarning = musicData.syncWarning || job.syncWarning;
      job.track = {
        lyricsTrack: lyricsData.track,
        musicTrack: musicData.track,
        durationDiffSec: musicData.durationDiffSec,
      };
      console.log(
        `[job ${jobId}] picked: "${musicData.track.title}" (${musicData.track.durationSec}s) | ${musicData.track.watchUrl} | diff=${musicData.durationDiffSec}s`
      );

      const resolved = await resolveAudioDownloadUrl(musicData.track.watchUrl, quality);

      job.status = "downloading";
      await downloadAudioToFile(resolved.downloadUrl, tmpAudio);

      job.status = "rendering";
      const sourceDurationSec = durationSec || musicData.track.durationSec || lyricsData.track.durationSec;
      const renderDurationSec = endSec !== null
        ? endSec - startSec
        : durationSec || (sourceDurationSec ? Math.max(0, sourceDurationSec - startSec) : null);
      const renderOptions = {
        cues: lyricsData.cues,
        track: lyricsData.track,
        audioPath: tmpAudio,
        outputPath: outVideo,
        durationSec: renderDurationSec,
        fps,
        offsetMs,
        startSec,
        endSec,
      };
      const result = theme === "code-editor"
        ? await renderCodeEditorLyricVideo(renderOptions)
        : await renderThemeLyricVideo({ ...renderOptions, theme });

      job.status = "done";
      job.outputPath = result.outputPath;
      job.meta = {
        ...result,
        theme,
        audioQuality: resolved.quality,
        cdn: resolved.cdn,
      };
      console.log(`[job ${jobId}] completed -> ${result.outputPath}`);
    } catch (err) {
      job.status = "failed";
      job.error = err.message;
      console.error(`[job ${jobId}] failed:`, err);
    } finally {
      if (fs.existsSync(tmpAudio)) {
        fs.unlink(tmpAudio, () => {});
      }
    }
  })();
});

app.get("/api/jobs/:jobId", (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job) {
    return res.status(404).json({ error: "Job not found" });
  }
  return res.json(job);
});

app.get("/api/jobs/:jobId/video", (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job) {
    return res.status(404).json({ error: "Job not found" });
  }
  if (job.status !== "done" || !job.outputPath || !fs.existsSync(job.outputPath)) {
    return res.status(409).json({
      error: "Video not ready yet",
      status: job.status,
      ...(job.error ? { detail: job.error } : {}),
    });
  }

  const outputPath = job.outputPath;
  let cleaned = false;
  const cleanupOutput = () => {
    if (cleaned) return;
    cleaned = true;
    fs.unlink(outputPath, (err) => {
      if (err && err.code !== "ENOENT") {
        console.error(`[job ${job.jobId}] output cleanup failed:`, err.message);
      } else {
        console.log(`[job ${job.jobId}] output cleaned up after delivery`);
      }
    });
  };

  res.once("finish", cleanupOutput);
  res.once("close", cleanupOutput);
  return res.sendFile(outputPath);
});

app.listen(PORT, () => {
  console.log(`Lyrics + Video service listening on http://localhost:${PORT}`);
});
