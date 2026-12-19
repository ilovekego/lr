import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const MUSIC_SEARCH_BASE =
  process.env.MUSIC_SEARCH_BASE?.trim() || "https://novaplay.apps.sadenet.tech/api/search";
const SAVETUBE_KEY_HEX =
  process.env.SAVETUBE_KEY_HEX || "C5D58EF67A7584E4A29F6C35BBC4EB12";
const RANDOM_CDN_URL = "https://media.savetube.vip/api/random-cdn";
const FALLBACK_CDNS = ["cdn401.savetube.vip", "cdn406.savetube.vip"];

const SAVETUBE_HEADERS = {
  Origin: "https://save-tube.com",
  Referer: "https://save-tube.com/",
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36",
  "Content-Type": "application/json",
  Accept: "application/json, text/plain, */*",
  "Accept-Language": "en-US,en;q=0.6",
  "sec-ch-ua": '"Chromium";v="158", "Not.A/Brand";v="24", "Brave";v="158"',
  "sec-ch-ua-mobile": "?0",
  "sec-ch-ua-platform": '"Windows"',
  "sec-fetch-dest": "empty",
  "sec-fetch-mode": "cors",
  "sec-fetch-site": "cross-site",
  "sec-gpc": "1",
};

const AVOID_KEYWORDS = [
  "official music video",
  "music video",
  "live",
  "slowed",
  "reverb",
  "sped up",
  "nightcore",
  "remix",
  "cover",
  "karaoke",
  "instrumental",
  "reaction",
  "behind the scenes",
  "extended",
];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function scoreTrackCandidate(item, query, targetDurationSec) {
  const title = String(item?.title || "").toLowerCase();
  const author = String(item?.author || "").toLowerCase();
  const q = String(query || "").toLowerCase();
  const dur = Number(item?.duration) || 0;

  let penalty = 0;

  // Strongly prefer tracks close to the lyrics duration
  if (targetDurationSec && dur > 0) {
    const diff = Math.abs(dur - targetDurationSec);
    penalty += diff * 25;
    if (diff > 20) penalty += 2000;
    if (diff > 45) penalty += 5000;
  }

  // Penalize music videos / live / remixes unless requested in query
  for (const kw of AVOID_KEYWORDS) {
    if (title.includes(kw) && !q.includes(kw)) {
      penalty += 800;
    }
  }

  // Reward clean audio / lyric / Topic uploads (no long video intros)
  if (title.includes("audio") || title.includes("lyric") || author.includes("topic")) {
    penalty -= 400;
  }

  return penalty;
}

function pickBestTrack(results = [], targetDurationSec = null, query = "", maxDiffSec = 5) {
  if (!Array.isArray(results) || results.length === 0) {
    return { best: null, durationDiffSec: null, exactMatch: false };
  }

  // Skip giant mixes/playlists (> 15 min) when individual tracks exist
  const singleTracks = results.filter((item) => {
    const dur = Number(item?.duration) || 0;
    return dur === 0 || dur <= 900;
  });

  const pool = singleTracks.length > 0 ? singleTracks : results;

  // If we know the lyrics duration, first filter to STRICT matches (within maxDiffSec)
  let candidates = pool;
  let exactMatch = false;

  if (targetDurationSec && targetDurationSec > 0) {
    const strict = pool.filter((item) => {
      const dur = Number(item?.duration) || 0;
      return dur > 0 && Math.abs(dur - targetDurationSec) <= maxDiffSec;
    });

    if (strict.length > 0) {
      candidates = strict;
      exactMatch = true;
    }
  }

  const ranked = [...candidates].sort(
    (a, b) =>
      scoreTrackCandidate(a, query, targetDurationSec) -
      scoreTrackCandidate(b, query, targetDurationSec)
  );

  const best = ranked[0];
  const bestDur = Number(best?.duration) || 0;
  const durationDiffSec =
    targetDurationSec && bestDur > 0 ? Math.abs(bestDur - targetDurationSec) : null;

  return { best, durationDiffSec, exactMatch };
}

export async function searchMusicTrack(
  query,
  targetDurationSec = null,
  { maxDiffSec = 5, strict = false } = {}
) {
  // Try clean audio query first if none specified, then raw query as fallback
  const queriesToTry = /\b(audio|lyric|lyrics|topic|official)\b/i.test(query)
    ? [query]
    : [`${query} audio`, query];

  let bestFallback = null;

  for (const q of queriesToTry) {
    const url = `${MUSIC_SEARCH_BASE}?q=${encodeURIComponent(q)}`;
    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });

    if (!res.ok) continue;

    const payload = await res.json();
    const candidateSummary = (payload?.results || [])
      .slice(0, 6)
      .map((r) => `"${r?.title}" [${Number(r?.duration) || 0}s]`)
      .join(", ");
    console.log(
      `[music/search] query="${q}" targetDuration=${targetDurationSec ?? "none"}s candidates=[${candidateSummary}]`
    );

    const result = pickBestTrack(payload?.results, targetDurationSec, q, maxDiffSec);

    if (result.best && result.exactMatch) {
      console.log(
        `[music/search] exactMatch=true picked="${result.best.title}" (${Number(result.best.duration) || 0}s, diff=${result.durationDiffSec}s) url=${result.best.url}`
      );
      // Found a version whose duration matches the lyrics within ±maxDiffSec!
      return {
        found: true,
        exactMatch: true,
        queryUsed: q,
        durationDiffSec: result.durationDiffSec,
        syncWarning: null,
        track: {
          id: result.best.id,
          title: result.best.title,
          artist: result.best.author || "",
          durationSec: Number(result.best.duration) || null,
          watchUrl: result.best.url,
          views: Number(result.best.views) || 0,
        },
      };
    }

    if (
      result.best &&
      (!bestFallback ||
        (result.durationDiffSec ?? Infinity) < (bestFallback.durationDiffSec ?? Infinity))
    ) {
      bestFallback = { ...result, queryUsed: q };
    }
  }

  // If strict mode is ON and nothing matched within ±maxDiffSec, abort instead of rendering out-of-sync video
  if (strict && targetDurationSec) {
    console.log(
      `[music/search] strict=true no match within ±${maxDiffSec}s of ${targetDurationSec}s (best diff=${bestFallback?.durationDiffSec ?? "n/a"}s)`
    );
    return {
      found: false,
      exactMatch: false,
      queryUsed: bestFallback?.queryUsed || query,
      durationDiffSec: bestFallback?.durationDiffSec ?? null,
      syncWarning: `No audio version found within ±${maxDiffSec}s of lyrics (${targetDurationSec}s)`,
      track: null,
    };
  }

  const best = bestFallback?.best || null;
  const diff = bestFallback?.durationDiffSec ?? null;

  console.log(
    `[music/search] fallback picked=${best ? `"${best.title}" (${Number(best.duration) || 0}s, diff=${diff ?? "n/a"}s) url=${best.url}` : "none"}`
  );

  return {
    found: Boolean(best),
    exactMatch: false,
    queryUsed: bestFallback?.queryUsed || query,
    durationDiffSec: diff,
    syncWarning:
      diff !== null && diff > maxDiffSec
        ? `Duration mismatch: audio is ${best.duration}s vs lyrics ~${targetDurationSec}s (${diff}s diff)`
        : null,
    track: best
      ? {
          id: best.id,
          title: best.title,
          artist: best.author || "",
          durationSec: Number(best.duration) || null,
          watchUrl: best.url,
          views: Number(best.views) || 0,
        }
      : null,
  };
}

export function decryptSaveTubePayload(b64Data, hexKey = SAVETUBE_KEY_HEX) {
  const raw = Buffer.from(String(b64Data).replace(/\s+/g, ""), "base64");
  if (raw.length < 16) {
    throw new Error("Encrypted SaveTube payload too short to contain IV");
  }

  const iv = raw.subarray(0, 16);
  const ciphertext = raw.subarray(16);
  const key = Buffer.from(hexKey.trim(), "hex");

  const decipher = crypto.createDecipheriv("aes-128-cbc", key, iv);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return JSON.parse(decrypted.toString("utf8"));
}

export async function getRandomSaveTubeCdn(timeoutMs = 12_000, retries = 3) {
  let lastErr = null;
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      const res = await fetch(RANDOM_CDN_URL, {
        headers: SAVETUBE_HEADERS,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if ([403, 429, 500, 502, 503, 504].includes(res.status)) {
        lastErr = new Error(`CDN selector HTTP ${res.status}`);
        await sleep(400 * (attempt + 1));
        continue;
      }
      if (!res.ok) {
        throw new Error(`CDN selector HTTP ${res.status}`);
      }
      const json = await res.json();
      if (json?.cdn) {
        return String(json.cdn).trim();
      }
      lastErr = new Error("Random CDN endpoint returned no 'cdn' host");
    } catch (err) {
      lastErr = err;
      await sleep(400 * (attempt + 1));
    }
  }
  throw lastErr || new Error("Failed to resolve SaveTube CDN");
}

async function getCandidateCdns(preferredCdn = null) {
  const list = [];
  if (preferredCdn && preferredCdn.trim()) {
    list.push(preferredCdn.trim());
  }
  try {
    const rand = await getRandomSaveTubeCdn(12_000, 2);
    if (rand && !list.includes(rand)) list.push(rand);
  } catch {
    // fall back below
  }
  for (const fb of FALLBACK_CDNS) {
    if (!list.includes(fb)) list.push(fb);
  }
  return list;
}

export async function fetchSaveTubeInfo(
  ytUrl,
  preferredCdn = null,
  timeoutMs = 18_000,
  retries = 3
) {
  const candidates = await getCandidateCdns(preferredCdn);
  let lastErr = null;

  for (let attempt = 0; attempt < retries; attempt++) {
    const host =
      candidates[attempt % candidates.length] ||
      (await getRandomSaveTubeCdn(12_000, 2));
    try {
      const res = await fetch(`https://${host}/v2/info`, {
        method: "POST",
        headers: SAVETUBE_HEADERS,
        body: JSON.stringify({ url: ytUrl }),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if ([403, 429, 500, 502, 503, 504].includes(res.status)) {
        lastErr = new Error(`SaveTube /v2/info HTTP ${res.status} on ${host}`);
        await sleep(500 * (attempt + 1));
        continue;
      }

      if (!res.ok) {
        throw new Error(`SaveTube /v2/info HTTP ${res.status} on ${host}`);
      }

      const payload = await res.json();
      if (!payload?.status || !payload?.data) {
        lastErr = new Error(payload?.message || "SaveTube info lookup failed");
        await sleep(400 * (attempt + 1));
        continue;
      }

      const decrypted = decryptSaveTubePayload(payload.data);
      return {
        cdn: host,
        id: decrypted.id,
        url: decrypted.url || ytUrl,
        title: decrypted.title,
        duration: decrypted.duration,
        key: decrypted.key,
        audioFormats: Array.isArray(decrypted.audio_formats)
          ? decrypted.audio_formats
          : [],
      };
    } catch (err) {
      lastErr = err;
      await sleep(500 * (attempt + 1));
    }
  }

  throw lastErr || new Error("SaveTube info failed after retries");
}

function extractDownloadUrl(dlJson) {
  if (!dlJson || typeof dlJson !== "object") return null;
  const data = dlJson.data;
  if (data && typeof data === "object") {
    for (const k of ["downloadUrl", "download_url", "url", "link"]) {
      if (data[k]) return data[k];
    }
  }
  for (const k of ["downloadUrl", "download_url", "url", "link"]) {
    if (dlJson[k]) return dlJson[k];
  }
  return null;
}

export async function resolveAudioDownloadUrl(
  ytUrl,
  quality = "128",
  timeoutMs = 25_000,
  retries = 2
) {
  const info = await fetchSaveTubeInfo(ytUrl, null, Math.min(timeoutMs, 18_000));
  const formats = info.audioFormats;
  const targetQ = String(quality ?? "128");

  const chosen =
    formats.find((f) => String(f?.quality ?? "") === targetQ) || formats[0] || null;

  const chosenQuality = String(chosen?.quality ?? targetQ);
  const mediaKey = chosen?.key || info.key;
  const directUrl = chosen?.url;

  if (directUrl) {
    return {
      downloadUrl: directUrl,
      quality: chosenQuality,
      title: info.title,
      cdn: info.cdn,
    };
  }

  if (!mediaKey) {
    throw new Error(`No media key available for audio quality '${chosenQuality}'`);
  }

  let lastErr = null;
  for (let attempt = 0; attempt < retries; attempt++) {
    const host = attempt === 0 ? info.cdn : await getRandomSaveTubeCdn(12_000, 2);
    try {
      const res = await fetch(`https://${host}/download`, {
        method: "POST",
        headers: SAVETUBE_HEADERS,
        body: JSON.stringify({
          downloadType: "audio",
          quality: chosenQuality,
          key: mediaKey,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if ([403, 429, 500, 502, 503, 504].includes(res.status)) {
        lastErr = new Error(`SaveTube /download HTTP ${res.status} on ${host}`);
        await sleep(500 * (attempt + 1));
        continue;
      }

      if (!res.ok) {
        throw new Error(`SaveTube /download HTTP ${res.status} on ${host}`);
      }

      const dlJson = await res.json();
      const downloadUrl = extractDownloadUrl(dlJson);
      if (!downloadUrl) {
        throw new Error("SaveTube /download returned no download URL");
      }

      return {
        downloadUrl,
        quality: chosenQuality,
        title: info.title,
        cdn: host,
      };
    } catch (err) {
      lastErr = err;
      await sleep(500 * (attempt + 1));
    }
  }

  throw lastErr || new Error("SaveTube audio download resolution failed");
}

export async function downloadAudioToFile(audioUrl, destPath) {
  if (!audioUrl) {
    throw new Error("Missing audio download URL");
  }

  fs.mkdirSync(path.dirname(path.resolve(destPath)), { recursive: true });

  const res = await fetch(audioUrl, {
    headers: {
      "User-Agent": SAVETUBE_HEADERS["User-Agent"],
      Referer: "https://save-tube.com/",
    },
    signal: AbortSignal.timeout(60_000),
  });

  if (!res.ok) {
    throw new Error(`Audio file download failed with HTTP ${res.status}`);
  }

  const contentType = res.headers.get("content-type") || "";
  if (contentType.includes("text/html") || contentType.includes("application/json")) {
    throw new Error(`Expected audio stream, got ${contentType}`);
  }

  if (!res.body) {
    throw new Error("Empty audio stream body");
  }

  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(destPath));
  return destPath;
}
// ALL audio candidates for a query (deduped across the clean-audio and
// raw searches), for joint scoring against lyrics candidates.
export async function searchMusicCandidates(query) {
  const queriesToTry = /\b(audio|lyric|lyrics|topic|official)\b/i.test(query)
    ? [query]
    : [`${query} audio`, query];

  const seen = new Map();
  for (const q of queriesToTry) {
    try {
      const url = `${MUSIC_SEARCH_BASE}?q=${encodeURIComponent(q)}`;
      const res = await fetch(url, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) continue;
      const payload = await res.json();
      for (const item of payload?.results || []) {
        const key = item?.url || item?.id;
        if (!key || seen.has(key)) continue;
        seen.set(key, {
          id: item.id,
          title: item.title || "",
          artist: item.author || "",
          durationSec: Number(item.duration) || 0,
          watchUrl: item.url,
          views: Number(item.views) || 0,
        });
      }
    } catch (err) {
      console.warn(`[music/candidates] search failed for "${q}": ${err.message}`);
    }
  }
  return [...seen.values()];
}
