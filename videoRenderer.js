import fs from "node:fs";
import path from "node:path";
import { runFfmpeg } from "./ffmpegRunner.js";
import { createCanvas } from "@napi-rs/canvas";

const WIDTH = 1280;
const HEIGHT = 720;

function formatClock(ms) {
  const safe = Math.max(0, Math.floor(ms / 1000));
  const m = String(Math.floor(safe / 60)).padStart(2, "0");
  const s = String(safe % 60).padStart(2, "0");
  return `${m}:${s}`;
}

function getTrackTitle(track) {
  return track?.title || track?.trackName || track?.name || "Track";
}

function getTrackArtist(track) {
  return track?.artist || track?.artistName || "ARTIST";
}

function getActiveCue(cues, syncMs) {
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    if (syncMs >= cue.startMs && syncMs < cue.endMs) {
      let end = i + 1;
      while (end < cues.length && cues[end].startMs === cue.startMs) end += 1;
      if (end === i + 1) return { cue, index: i };
      return {
        index: i,
        cue: {
          ...cue,
          text: cues.slice(i, end).map((item) => item.text).filter(Boolean).join(" "),
          endMs: Math.max(...cues.slice(i, end).map((item) => item.endMs)),
        },
      };
    }
  }
  return { cue: null, index: -1 };
}

function getAnchorCueIndex(cues, syncMs) {
  if (!Array.isArray(cues) || cues.length === 0) return -1;
  const active = getActiveCue(cues, syncMs);
  if (active.index !== -1) return active.index;

  let lastStarted = -1;
  for (let i = 0; i < cues.length; i++) {
    if (syncMs >= cues[i].startMs) {
      lastStarted = i;
    } else {
      break;
    }
  }
  return lastStarted >= 0 ? lastStarted : 0;
}

// Between cues (intro / beat break / outro) with a real gap: renderers show
// an instrumental state instead of stretching the previous lyric.
function getInstrumentalState(cues, syncMs) {
  if (!Array.isArray(cues) || cues.length === 0) return null;
  if (getActiveCue(cues, syncMs).cue) return null;
  const next = cues.find((cue) => cue.startMs > syncMs) || null;
  const prev = [...cues].reverse().find((cue) => cue.endMs <= syncMs) || null;
  const gapStart = prev ? prev.endMs : 0;
  const gapEnd = next ? next.startMs : null;
  if (gapEnd !== null && gapEnd - gapStart < 3000) return null;
  if (!prev && gapEnd !== null && gapEnd < 4000) return null; // short intro
  return { gapStart, gapEnd, next };
}

function escapeJsString(str) {
  return String(str || "")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"');
}

function fitText(ctx, text, maxWidth, suffix = "…") {
  let value = String(text || "");
  if (ctx.measureText(value).width <= maxWidth) return value;
  while (value.length > 1 && ctx.measureText(`${value}${suffix}`).width > maxWidth) {
    value = value.slice(0, -1);
  }
  return `${value}${suffix}`;
}

function wrapWords(ctx, text, maxWidth, maxLines = Infinity) {
  const words = String(text || "").split(/\s+/).filter(Boolean);
  const lines = [];
  let current = "";

  for (let index = 0; index < words.length; index += 1) {
    const word = words[index];
    const candidate = current ? `${current} ${word}` : word;
    if (current && ctx.measureText(candidate).width > maxWidth) {
      lines.push(current);
      current = word;
      if (lines.length >= maxLines - 1) {
        const remaining = [current, ...words.slice(index + 1)].join(" ");
        lines.push(fitText(ctx, remaining, maxWidth));
        return lines;
      }
    } else {
      current = candidate;
    }
  }

  if (current) lines.push(current);
  return lines.slice(0, maxLines);
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

function drawEditorFrame(ctx, { cues, currentMs, syncMs, totalMs, track }) {
  const trackTitle = getTrackTitle(track);
  const trackArtist = getTrackArtist(track);
  const safeCues = Array.isArray(cues) ? cues : [];

  // Outer background
  ctx.fillStyle = "#0b0f14";
  ctx.fillRect(0, 0, WIDTH, HEIGHT);

  // Code editor window
  const padX = 48;
  const padY = 40;
  const boxW = WIDTH - padX * 2;
  const boxH = HEIGHT - padY * 2;

  ctx.fillStyle = "#0f161e";
  drawRoundedRect(ctx, padX, padY, boxW, boxH, 16);

  ctx.strokeStyle = "#1f2a37";
  ctx.lineWidth = 2;
  ctx.strokeRect(padX, padY, boxW, boxH);

  // Top title bar
  ctx.fillStyle = "#090d12";
  drawRoundedRect(ctx, padX, padY, boxW, 48, [16, 16, 0, 0]);

  // macOS-style traffic lights
  const dots = [
    { x: padX + 26, color: "#ff5f56" },
    { x: padX + 50, color: "#ffbd2e" },
    { x: padX + 74, color: "#27c93f" },
  ];
  for (const d of dots) {
    ctx.beginPath();
    ctx.arc(d.x, padY + 24, 7, 0, Math.PI * 2);
    ctx.fillStyle = d.color;
    ctx.fill();
  }

  // Title text
  ctx.fillStyle = "#e5e7eb";
  ctx.font = "bold 22px Consolas, 'Courier New', monospace";
  ctx.fillText("player.js - node-lyrics-renderer", padX + 104, padY + 30);

  // Track label & clock on top right (clock uses actual playback time currentMs)
  const titleLabel = `${String(trackArtist).toUpperCase()} - ${trackTitle}  |  ${formatClock(
    currentMs
  )}`;
  ctx.font = "19px Consolas, 'Courier New', monospace";
  const labelW = ctx.measureText(titleLabel).width;
  ctx.fillStyle = "#9ca3af";
  ctx.fillText(titleLabel, padX + boxW - labelW - 24, padY + 30);

  // Line number gutter
  const gutterX = padX;
  const gutterW = 68;
  ctx.fillStyle = "#0b1117";
  ctx.fillRect(gutterX, padY + 48, gutterW, boxH - 48);

  // Subtle live activity meter strip along top of editor body
  const pulse = 0.5 + 0.5 * Math.sin((currentMs / 1000) * Math.PI * 2);
  ctx.fillStyle = `rgba(56, 189, 248, ${(0.08 + pulse * 0.08).toFixed(3)})`;
  ctx.fillRect(gutterX + gutterW, padY + 48, boxW - gutterW, 2);

  const { cue: activeCue, index: activeIndex } = getActiveCue(safeCues, syncMs);
  const anchorIndex = getAnchorCueIndex(safeCues, syncMs);

  // Smooth scroll offset within current cue so lines drift upward continuously
  let scrollFrac = 0;
  if (activeCue) {
    const span = Math.max(1, activeCue.endMs - activeCue.startMs);
    const rawFrac = Math.min(1, Math.max(0, (syncMs - activeCue.startMs) / span));
    scrollFrac = Math.pow(rawFrac, 1.35) * 0.35;
  } else if (anchorIndex >= 0 && safeCues[anchorIndex]) {
    const prevCue = safeCues[anchorIndex];
    const nextCue = safeCues[anchorIndex + 1];
    if (nextCue && nextCue.startMs > prevCue.endMs) {
      const gapFrac = Math.min(
        1,
        Math.max(0, (syncMs - prevCue.endMs) / (nextCue.startMs - prevCue.endMs))
      );
      scrollFrac = gapFrac * 0.65;
    }
  }

  // Expanded code header block above the live lyric stream
  const headerLines = [
    {
      num: 1,
      text: `import { createLyricStream } from "./lrc-engine.js";`,
      color: "#c084fc",
      alpha: 0.85,
    },
    {
      num: 2,
      text: `// Node.js Live Lyric Stream - ${trackTitle}`,
      color: "#6b7280",
      alpha: 0.9,
    },
    {
      num: 3,
      text: `const trackMeta = { artist: "${escapeJsString(trackArtist)}", cues: ${safeCues.length} };`,
      color: "#34d399",
      alpha: 0.9,
    },
    {
      num: 4,
      text: `const runtime = { engine: "node", sync: "lrc-ms", cue: ${
        activeIndex >= 0 ? activeIndex + 1 : 0
      }/${safeCues.length}, clock: "${formatClock(currentMs)}" };`,
      color: "#60a5fa",
      alpha: 0.94,
    },
    {
      num: 5,
      text: `async function streamLyrics(trackMeta, runtime) {`,
      color: "#38bdf8",
      alpha: 0.96,
    },
    {
      num: 6,
      text: `  const state = { activeIndex: ${activeIndex}, syncMs: ${Math.round(syncMs)} };`,
      color: "#93c5fd",
      alpha: 0.92,
    },
  ];

  const streamTopY = padY + 300;
  const streamBottomY = padY + boxH - 134;
  const rowHeight = 72;
  const activeSlotOffset = 1.1; // Active cue sits near the middle of the visible stream

  const gutterXInner = gutterX + gutterW;
  const codeX = gutterXInner + 24;
  const maxCodeW = boxW - gutterW - 48;
  let activeLineCount = 0;

  // Render static top header lines
  headerLines.forEach((hl, i) => {
    const y = padY + 86 + i * 31;
    ctx.save();
    ctx.globalAlpha = hl.alpha;

    ctx.fillStyle = "#4b5563";
    ctx.font = "19px Consolas, 'Courier New', monospace";
    const numStr = String(hl.num);
    ctx.fillText(numStr, gutterX + gutterW - 22 - ctx.measureText(numStr).width, y);

    ctx.fillStyle = hl.color;
    ctx.font = "22px Consolas, 'Courier New', monospace";
    const headerStr = fitText(ctx, hl.text, maxCodeW);
    ctx.fillText(headerStr, codeX, y);
    ctx.restore();
  });

  // Render scrolling window of cues (past lines above fading out, active in middle, upcoming below)
  const visibleRadius = 5;
  const startIdx = Math.max(0, anchorIndex - visibleRadius);
  const endIdx = Math.min(safeCues.length - 1, anchorIndex + visibleRadius + 2);

  for (let idx = startIdx; idx <= endIdx; idx++) {
    const cue = safeCues[idx];
    if (activeCue && idx > activeIndex && cue.startMs === activeCue.startMs) continue;
    const relPos = idx - anchorIndex - scrollFrac;
    const y = streamTopY + (relPos + activeSlotOffset) * rowHeight;

    if (y < streamTopY - rowHeight * 1.4 || y > streamBottomY + rowHeight * 1.1) {
      continue;
    }

    const isCurrent = idx === activeIndex && Boolean(activeCue);
    const isPast = idx < activeIndex || (!isCurrent && syncMs >= cue.endMs);
    const currentCue = isCurrent ? activeCue : cue;

    // Compute smooth fade: older lines above fade out as they move higher
    let alpha = 1;
    if (relPos < activeSlotOffset) {
      const distAbove = activeSlotOffset - relPos;
      alpha = Math.max(0.12, 1 - distAbove * 0.24);
    } else if (!isCurrent) {
      const distBelow = relPos - activeSlotOffset;
      alpha = Math.max(0.28, 0.78 - (distBelow - 1) * 0.16);
    }

    ctx.save();
    ctx.globalAlpha = Math.min(1, Math.max(0, alpha));

    if (isCurrent) {
      ctx.fillStyle = "rgba(245, 158, 11, 0.15)";
      ctx.fillRect(padX, y - 42, boxW, 250);
      ctx.fillStyle = "#f97316";
      ctx.fillRect(padX, y - 42, 5, 250);
    } else if (isPast) {
      ctx.fillStyle = "rgba(148, 163, 184, 0.04)";
      ctx.fillRect(gutterXInner, y - 24, boxW - gutterW, 34);
    }

    // Line number in gutter
    ctx.fillStyle = isCurrent ? "#fbbf24" : isPast ? "#475569" : "#64748b";
    ctx.font = "19px Consolas, 'Courier New', monospace";
    const lineNumStr = String(headerLines.length + idx + 1);
    ctx.fillText(
      lineNumStr,
      gutterX + gutterW - 22 - ctx.measureText(lineNumStr).width,
      y
    );

    ctx.font = isCurrent
      ? "bold 50px Consolas, 'Courier New', monospace"
      : "30px Consolas, 'Courier New', monospace";

    if (isCurrent) {
      const span = Math.max(1, currentCue.endMs - currentCue.startMs);
      const typingSpan = Math.min(4500, Math.max(450, span * 0.72));
      const progressInCue = Math.min(
        1,
        Math.max(0, (syncMs - currentCue.startMs) / typingSpan)
      );
      const typedText = currentCue.text.slice(
        0,
        Math.max(1, Math.floor(currentCue.text.length * progressInCue))
      );

      const prefix = `    emit("${formatClock(currentCue.startMs)}", "`;
      const suffix = `");`;
      const safeTyped = escapeJsString(typedText);

      ctx.font = "26px Consolas, 'Courier New', monospace";
      ctx.fillStyle = "#c084fc";
      ctx.fillText(prefix, codeX, y - 4);
      const lyricTopY = y + 48;
      const activeBottomY = padY + boxH - 68;
      const activeHeight = Math.max(80, activeBottomY - lyricTopY);
      let lyricFontSize = 50;
      let lyricLineHeight = 56;
      let wrapped = [];
      do {
        ctx.font = `bold ${lyricFontSize}px Consolas, 'Courier New', monospace`;
        lyricLineHeight = Math.round(lyricFontSize * 1.12);
        wrapped = wrapWords(ctx, safeTyped, maxCodeW);
        if (wrapped.length * lyricLineHeight <= activeHeight || lyricFontSize <= 18) break;
        lyricFontSize -= 2;
      } while (lyricFontSize >= 18);
      activeLineCount = wrapped.length;

      ctx.fillStyle = "#fbbf24";
      wrapped.forEach((line, lineIndex) => {
        ctx.fillText(line, codeX + 28, lyricTopY + lineIndex * lyricLineHeight);
      });

      const lastLine = wrapped[wrapped.length - 1] || "";
      const lastLineY = lyricTopY + Math.max(0, wrapped.length - 1) * lyricLineHeight;
      const lastLineW = ctx.measureText(lastLine).width;
      ctx.font = "26px Consolas, 'Courier New', monospace";
      ctx.fillStyle = "#c084fc";
      if (lastLineW + ctx.measureText(suffix).width + 42 <= maxCodeW) {
        ctx.fillText(suffix, codeX + 28 + lastLineW + 8, lastLineY);
      }

      // Blinking cursor at the end of the active lyric.
      if (Math.floor(currentMs / 350) % 2 === 0) {
        ctx.fillStyle = "#f97316";
        ctx.fillRect(codeX + 28 + lastLineW + 2, lastLineY - lyricFontSize + 8, 4, lyricFontSize - 4);
      }
    } else {
      const previewLine = isPast
        ? `    // [${formatClock(cue.startMs)}] ${cue.text}`
        : `    // queue[${idx}] [${formatClock(cue.startMs)}] ${cue.text}`;
      ctx.fillStyle = isPast ? "#94a3b8" : "#6b7280";

      const displayStr = fitText(ctx, previewLine, maxCodeW);
      ctx.fillText(displayStr, codeX, y);
    }

    ctx.restore();
  }

  // Instrumental break: beats indicator in the active slot, next lyric
  // appears at its own timestamp instead of slow-revealing across the gap.
  const instrumental = getInstrumentalState(safeCues, syncMs);
  if (instrumental) {
    const y = streamTopY + activeSlotOffset * rowHeight;
    const beat = Math.floor(currentMs / 450) % 4;
    const dots = [0, 1, 2, 3].map((i) => (i === beat ? "●" : "○")).join(" ");
    ctx.save();
    ctx.fillStyle = "rgba(10, 22, 34, 0.96)";
    ctx.fillRect(padX, y - 42, boxW, 160);
    ctx.fillStyle = "rgba(56, 189, 248, 0.12)";
    ctx.fillRect(padX, y - 42, boxW, 160);
    ctx.fillStyle = "#38bdf8";
    ctx.fillRect(padX, y - 42, 5, 160);
    ctx.font = "26px Consolas, 'Courier New', monospace";
    ctx.fillStyle = "#c084fc";
    ctx.fillText(`    emit("${formatClock(syncMs)}", "`, codeX, y - 4);
    ctx.font = "bold 44px Consolas, 'Courier New', monospace";
    ctx.fillStyle = "#38bdf8";
    ctx.fillText(`♪ Instrumental ♪  ${dots}`, codeX + 28, y + 52);
    ctx.font = "22px Consolas, 'Courier New', monospace";
    ctx.fillStyle = "#6b7280";
    ctx.fillText(
      instrumental.next
        ? `    // beats... next lyric at ${formatClock(instrumental.next.startMs)}`
        : `    // beats... outro`,
      codeX,
      y + 92
    );
    ctx.restore();
    activeLineCount = Math.max(activeLineCount, 2);
  }

  // Closing function code lines just above the bottom telemetry bar
  const closeLines = [
    {
      text: `  return { ok: true, cueIndex: ${activeIndex}, t: "${formatClock(currentMs)}" };`,
      color: "#60a5fa",
    },
    {
      text: `}`,
      color: "#38bdf8",
    },
  ];

  if (activeLineCount <= 3) closeLines.forEach((cl, i) => {
    const cy = padY + boxH - 102 + i * 24;
    const cNum = headerLines.length + safeCues.length + i + 1;
    ctx.fillStyle = "#4b5563";
    ctx.font = "19px Consolas, 'Courier New', monospace";
    const numStr = String(cNum);
    ctx.fillText(numStr, gutterX + gutterW - 22 - ctx.measureText(numStr).width, cy);

    ctx.fillStyle = cl.color;
    ctx.font = "21px Consolas, 'Courier New', monospace";
    ctx.fillText(fitText(ctx, cl.text, maxCodeW), codeX, cy);
  });

  // Subtle bottom status / telemetry strip inside editor window
  const footerY = padY + boxH - 54;
  ctx.fillStyle = "#0b1117";
  ctx.fillRect(padX, footerY - 14, boxW, 30);

  const statusText = activeCue
    ? `ACTIVE CUE #${activeIndex + 1}/${safeCues.length}  |  WINDOW ${formatClock(
        activeCue.startMs
      )} -> ${formatClock(activeCue.endMs)}  |  SYNC ${Math.round(syncMs)}ms`
    : `${instrumental ? "INSTRUMENTAL / BEATS" : "IDLE / BETWEEN CUES"}  |  SYNC ${Math.round(syncMs)}ms  |  TOTAL ${formatClock(
        totalMs
      )}`;
  if (activeLineCount <= 3) {
    ctx.font = "18px Consolas, 'Courier New', monospace";
    ctx.fillStyle = activeCue ? "#38bdf8" : "#6b7280";
    ctx.fillText(statusText, codeX, footerY + 6);
  }

  // Progress bar aligned to actual audio duration (currentMs / totalMs)
  const barX = padX + 24;
  const barY = padY + boxH - 22;
  const barW = boxW - 48;
  const barH = 6;
  const ratio = Math.min(1, Math.max(0, currentMs / Math.max(1, totalMs)));

  ctx.fillStyle = "#1f2937";
  ctx.fillRect(barX, barY, barW, barH);
  ctx.fillStyle = "#22c55e";
  ctx.fillRect(barX, barY, barW * ratio, barH);
}

export async function renderCodeEditorLyricVideo({
  cues,
  track,
  audioPath,
  outputPath,
  durationSec,
  fps = 15,
  offsetMs = 0,
  startSec = 0,
  endSec = null,
}) {
  fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });

  const trackTitle = getTrackTitle(track);
  const safeStartSec = Math.max(0, Number(startSec) || 0);
  const requestedEndSec = endSec === null || endSec === undefined ? null : Number(endSec);
  const fallbackDuration = Number(durationSec) || Number(track?.durationSec) || 60;
  const totalSec = Math.max(
    1,
    requestedEndSec !== null && Number.isFinite(requestedEndSec)
      ? requestedEndSec - safeStartSec
      : fallbackDuration
  );
  const totalMs = totalSec * 1000;
  const totalFrames = Math.ceil(totalSec * fps);

  console.log(
    `[render] start: "${trackTitle}" | totalSec=${totalSec} | startSec=${safeStartSec} | endSec=${requestedEndSec ?? "audio end"} | fps=${fps} | offsetMs=${offsetMs} | frames=${totalFrames}`
  );

  const canvas = createCanvas(WIDTH, HEIGHT);
  const ctx = canvas.getContext("2d");

  const ffmpegArgs = [
    "-y",
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgba",
    "-s",
    `${WIDTH}x${HEIGHT}`,
    "-r",
    String(fps),
    "-i",
    "pipe:0",
    "-ss",
    String(safeStartSec),
    "-i",
    audioPath,
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-preset",
    "veryfast",
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    "-t",
    String(totalSec),
    "-shortest",
    outputPath,
  ];

  function* frames() {
    for (let frame = 0; frame < totalFrames; frame++) {
      const currentMs = (frame / fps) * 1000;
      const syncMs = Math.max(0, safeStartSec * 1000 + currentMs - offsetMs);
      drawEditorFrame(ctx, { cues, currentMs, syncMs, totalMs, track });
      yield canvas.data();
    }
  }
  await runFfmpeg(ffmpegArgs, frames());

  return {
    outputPath,
    durationSec: totalSec,
    fps,
    offsetMs,
    startSec: safeStartSec,
    endSec: requestedEndSec,
    frames: totalFrames,
  };
}
