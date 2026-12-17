const LYRICS_API_BASE = "https://apiss.vinniedigitalhub.co.ke/search/lyrics";

function parseTimestampMs(minStr, secStr, fracStr) {
  const min = Number(minStr);
  const sec = Number(secStr);
  const frac = fracStr.length === 2 ? Number(fracStr) * 10 : Number(fracStr);
  return min * 60_000 + sec * 1_000 + frac;
}

export function parseSyncedLyrics(syncedLyrics, trackDurationSec = 0) {
  const lineRegex = /^\[(\d{2}):(\d{2})\.(\d{2,3})\]\s*(.*)$/;
  const entries = [];

  for (const rawLine of syncedLyrics.split(/\r?\n/)) {
    const match = rawLine.trim().match(lineRegex);
    if (!match) continue;

    entries.push({
      startMs: parseTimestampMs(match[1], match[2], match[3]),
      text: match[4].trim(),
    });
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

    const endMs = next ? Math.max(current.startMs + 500, next.startMs) : fallbackEnd;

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
  const lines = plainLyrics
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);

  if (!lines.length) return [];

  const totalMs = Math.max(30_000, trackDurationSec * 1000);
  const weights = lines.map(l => Math.max(8, l.length));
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

export async function fetchSongLyrics(query) {
  const url = `${LYRICS_API_BASE}?q=${encodeURIComponent(query)}`;
  const res = await fetch(url, {
    headers: { Accept: "application/json" },
  });

  if (!res.ok) {
    throw new Error(`Lyrics upstream failed with HTTP ${res.status}`);
  }

  const payload = await res.json();
  const item = Array.isArray(payload?.result) ? payload.result[0] : payload?.result;

  if (!payload?.status || !item) {
    return {
      found: false,
      query,
      track: null,
      cues: [],
      hasSyncedTimestamps: false,
    };
  }

  const durationSec = Number(item.duration) || 0;
  const hasSynced = typeof item.syncedLyrics === "string" && item.syncedLyrics.trim().length > 0;
  const cues = hasSynced
    ? parseSyncedLyrics(item.syncedLyrics, durationSec)
    : buildFallbackCuesFromPlain(item.plainLyrics || "", durationSec || 180);

  return {
    found: true,
    query,
    hasSyncedTimestamps: hasSynced,
    track: {
      id: item.id ?? null,
      trackName: item.trackName || query,
      artistName: item.artistName || "Unknown Artist",
      albumName: item.albumName || "",
      durationSec,
    },
    plainLyrics: item.plainLyrics || "",
    cues,
  };
}