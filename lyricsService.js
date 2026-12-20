const LRCLIB_BASE = "https://lrclib.net/api";
const LEGACY_LYRICS_API_BASE = "https://apiss.vinniedigitalhub.co.ke/search/lyrics";
const USER_AGENT = "lr-lyrics-service/1.1 (sync-matching)";

function parseTimestampMs(minStr, secStr, fracStr) {
  const min = Number(minStr);
  const sec = Number(secStr);
  const frac = fracStr.length === 2 ? Number(fracStr) * 10 : Number(fracStr);
  return min * 60_000 + sec * 1_000 + frac;
}

export function parseSyncedLyrics(syncedLyrics, trackDurationSec = 0) {
  // LRC lines: [mm:ss.xx] text. Also honour an [offset:ms] tag and
  // multiple timestamps on one line ([00:12.40][00:45.10] Chorus).
  let offsetMs = 0;
  const entries = [];

  for (const rawLine of String(syncedLyrics || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    const offsetMatch = line.match(/^\[offset:\s*(-?\d+)\s*\]$/i);
    if (offsetMatch) {
      offsetMs = Number(offsetMatch[1]) || 0;
      continue;
    }
    const stamps = [...line.matchAll(/\[(\d{1,2}):(\d{2})\.(\d{2,3})\]/g)];
    if (!stamps.length) continue;
    const text = line.replace(/\[(\d{1,2}):(\d{2})\.(\d{2,3})\]/g, "").trim();
    for (const stamp of stamps) {
      entries.push({
        startMs: Math.max(0, parseTimestampMs(stamp[1], stamp[2], stamp[3]) - offsetMs),
        text,
      });
    }
  }

  entries.sort((a, b) => a.startMs - b.startMs);

  const cues = [];
  for (let i = 0; i < entries.length; i++) {
    const current = entries[i];
    if (!current.text) continue; // blank line acts as end marker for prior cue

    const next = entries[i + 1];
    const fallbackEnd =
      trackDurationSec > 0
        ? Math.max(current.startMs + 2500, trackDurationSec * 1000)
        : current.startMs + 3500;

    let endMs = next ? Math.max(current.startMs + 500, next.startMs) : fallbackEnd;

    // Instrumental break: a cue's end defaults to the next line's start, so a
    // line before a long beat pause would "sing" across the whole break and
    // reveal in slow motion. Cap its display end at a plausible singing
    // duration (by line length); the rest is a gap the renderers show as an
    // instrumental state. Normal line spacing is untouched.
    const gapMs = endMs - current.startMs;
    if (gapMs > 6500) {
      const singMs = Math.min(6000, Math.max(2200, current.text.length * 95));
      if (gapMs - singMs > 3000) endMs = current.startMs + singMs;
    }

    cues.push({
      index: cues.length,
      startMs: current.startMs,
      endMs,
      durationMs: endMs - current.startMs,
      text: current.text,
    });
  }

  return cues;
}

export function buildFallbackCuesFromPlain(plainLyrics, trackDurationSec = 180) {
  const lines = String(plainLyrics || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (!lines.length) return [];

  const totalMs = Math.max(30_000, trackDurationSec * 1000);
  const weights = lines.map((l) => Math.max(8, l.length));
  const weightSum = weights.reduce((acc, w) => acc + w, 0);

  let cursorMs = 0;
  return lines.map((text, index) => {
    const durationMs = Math.max(1500, Math.round((weights[index] / weightSum) * totalMs));
    const cue = {
      index,
      startMs: cursorMs,
      endMs: cursorMs + durationMs,
      durationMs,
      text,
      isEstimated: true,
    };
    cursorMs += durationMs;
    return cue;
  });
}

// "Song by Artist" / "Artist - Song" / free text -> { track, artist }
export function parseSongQuery(query) {
  const q = String(query || "").trim();
  const byMatch = q.match(/^(.+?)\s+by\s+(.+)$/i);
  if (byMatch) return { track: byMatch[1].trim(), artist: byMatch[2].trim() };
  const dashMatch = q.match(/^(.+?)\s+-\s+(.+)$/);
  if (dashMatch) return { artist: dashMatch[1].trim(), track: dashMatch[2].trim() };
  return { track: q, artist: "" };
}

function toCandidate(item) {
  const durationSec = Number(item?.duration) || 0;
  const hasSynced =
    typeof item?.syncedLyrics === "string" && item.syncedLyrics.trim().length > 0;
  return {
    id: item?.id ?? null,
    trackName: item?.trackName || item?.name || "",
    artistName: item?.artistName || "Unknown Artist",
    albumName: item?.albumName || "",
    durationSec,
    hasSyncedTimestamps: hasSynced,
    plainLyrics: item?.plainLyrics || "",
    syncedLyrics: hasSynced ? item.syncedLyrics : "",
    cues: hasSynced
      ? parseSyncedLyrics(item.syncedLyrics, durationSec)
      : buildFallbackCuesFromPlain(item?.plainLyrics || "", durationSec || 180),
  };
}

async function lrclibSearch(params) {
  const url = `${LRCLIB_BASE}/search?${new URLSearchParams(params)}`;
  const res = await fetch(url, {
    headers: { Accept: "application/json", "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`LRCLIB search failed with HTTP ${res.status}`);
  const rows = await res.json();
  return Array.isArray(rows) ? rows : [];
}

// ALL lyrics candidates for a query, synced first. This replaces the old
// single-result API: LRCLIB holds many entries per song with different
// intro offsets, and picking result[0] is what put songs out of sync.
export async function fetchLyricsCandidates(query) {
  const { track, artist } = parseSongQuery(query);
  const seen = new Map();

  const searches = [];
  if (artist) searches.push({ track_name: track, artist_name: artist });
  searches.push({ q: query });
  if (artist) searches.push({ q: `${track} ${artist}` });

  for (const params of searches) {
    try {
      for (const row of await lrclibSearch(params)) {
        if (row?.id != null && !seen.has(row.id)) seen.set(row.id, row);
      }
    } catch (err) {
      console.warn(`[lyrics] LRCLIB search failed (${JSON.stringify(params)}): ${err.message}`);
    }
    // Enough candidates to score; don't hammer the API.
    if (seen.size >= 20) break;
  }

  let candidates = [...seen.values()].map(toCandidate);

  // Legacy single-result API only as a last resort when LRCLIB has nothing.
  if (!candidates.length) {
    try {
      const res = await fetch(`${LEGACY_LYRICS_API_BASE}?q=${encodeURIComponent(query)}`, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(20_000),
      });
      if (res.ok) {
        const payload = await res.json();
        const items = Array.isArray(payload?.result) ? payload.result : [payload?.result];
        candidates = items.filter(Boolean).map(toCandidate);
      }
    } catch (err) {
      console.warn(`[lyrics] legacy lyrics API failed: ${err.message}`);
    }
  }

  // Synced candidates first; plain-only entries keep estimated cues and
  // are only used when nothing synced exists at all.
  candidates.sort((a, b) => Number(b.hasSyncedTimestamps) - Number(a.hasSyncedTimestamps));
  return candidates;
}

export async function fetchSongLyrics(query) {
  const candidates = await fetchLyricsCandidates(query);
  const item = candidates[0] || null;

  if (!item) {
    return { found: false, query, track: null, cues: [], hasSyncedTimestamps: false };
  }

  return {
    found: true,
    query,
    hasSyncedTimestamps: item.hasSyncedTimestamps,
    track: {
      id: item.id,
      trackName: item.trackName || query,
      artistName: item.artistName,
      albumName: item.albumName,
      durationSec: item.durationSec,
    },
    plainLyrics: item.plainLyrics,
    cues: item.cues,
  };
}
