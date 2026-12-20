import fs from "node:fs";
import path from "node:path";
import { runFfmpeg } from "./ffmpegRunner.js";
import { createCanvas } from "@napi-rs/canvas";
import { beatPulse, cueEntry, drawParticles, easeOutBack } from "./lifeLayer.js";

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

const SECTIONS = [
  { file: "intro.js", label: "intro", fn: "playIntro" },
  { file: "verse.js", label: "verse", fn: "singVerse" },
  { file: "chorus.js", label: "chorus", fn: "singChorus" },
  { file: "bridge.js", label: "bridge", fn: "singBridge" },
  { file: "outro.js", label: "outro", fn: "playOutro" },
];
function sectionFor(cues, anchorIndex) {
  if (!cues.length) return { ...SECTIONS[0], index: 0, firstCue: 0 };
  const idx = Math.min(SECTIONS.length - 1, Math.floor((Math.max(0, anchorIndex) / cues.length) * SECTIONS.length));
  return { ...SECTIONS[idx], index: idx, firstCue: Math.floor((idx / SECTIONS.length) * cues.length) };
}

function drawEditorFrame(ctx, { cues, currentMs, syncMs, totalMs, track }) {
  const trackTitle = getTrackTitle(track);
  const trackArtist = getTrackArtist(track);
  const safeCues = Array.isArray(cues) ? cues : [];
  const { cue: activeCue, index: activeIndex } = getActiveCue(safeCues, syncMs);
  const anchorIndex = getAnchorCueIndex(safeCues, syncMs);
  const section = sectionFor(safeCues, anchorIndex);

  // Outer background
  ctx.fillStyle = "#0b0f14";
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  drawParticles(ctx, { width: WIDTH, height: HEIGHT, currentMs, color: "#38bdf8", count: 20, alpha: 0.22, size: 2 });

  // Code editor window
  const padX = 48;
  const padY = 40;
  const boxW = WIDTH - padX * 2;
  const boxH = HEIGHT - padY * 2;

  ctx.fillStyle = "#0f161e";
  drawRoundedRect(ctx, padX, padY, boxW, boxH, 16);

  const pulse = beatPulse(currentMs);
  ctx.strokeStyle = `rgba(56, 189, 248, ${(0.25 + pulse * 0.45).toFixed(3)})`;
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
  ctx.fillText(`${section.file} - node-lyrics-renderer`, padX + 104, padY + 30);

  // Track label & clock on top right (clock uses actual playback time currentMs)
  const titleLabel = `${String(trackArtist).toUpperCase()} - ${trackTitle}  |  ${formatClock(
    currentMs
  )}`;
  ctx.font = "19px Consolas, 'Courier New', monospace";
  const labelW = ctx.measureText(titleLabel).width;
  ctx.fillStyle = "#9ca3af";
  ctx.fillText(titleLabel, padX + boxW - labelW - 24, padY + 30);

  // File tabs: the active page changes with the song section
  const tabY = padY + 48;
  ctx.fillStyle = "#0a0f16";
  ctx.fillRect(padX, tabY, boxW, 36);
  let tabX = padX + 12;
  ctx.font = "19px Consolas, 'Courier New', monospace";
  SECTIONS.forEach((s, i) => {
    const tw = ctx.measureText(s.file).width + 44;
    const isActiveTab = i === section.index;
    if (isActiveTab) {
      ctx.fillStyle = "#16202c";
      drawRoundedRect(ctx, tabX, tabY + 4, tw, 32, [8, 8, 0, 0]);
      ctx.fillStyle = "#fbbf24";
      ctx.fillRect(tabX, tabY + 4, tw, 3);
    }
    ctx.fillStyle = isActiveTab ? "#fde68a" : "#64748b";
    ctx.fillText(s.file, tabX + 14, tabY + 26);
    if (isActiveTab && Math.floor(currentMs / 500) % 2 === 0) {
      ctx.fillStyle = "#f97316";
      ctx.beginPath(); ctx.arc(tabX + tw - 14, tabY + 19, 4, 0, Math.PI * 2); ctx.fill();
    } else {
      ctx.fillStyle = "#475569";
      ctx.fillText("×", tabX + tw - 20, tabY + 26);
    }
    tabX += tw + 6;
  });
  ctx.fillStyle = "#475569";
  ctx.fillText("+", tabX + 4, tabY + 26);

  // Line number gutter
  const gutterX = padX;
  const gutterW = 68;
  ctx.fillStyle = "#0b1117";
  ctx.fillRect(gutterX, padY + 84, gutterW, boxH - 84);

  // Subtle live activity meter strip along top of editor body
  ctx.fillStyle = `rgba(56, 189, 248, ${(0.08 + pulse * 0.14).toFixed(3)})`;
  ctx.fillRect(gutterX + gutterW, padY + 84, boxW - gutterW, 2);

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
  const sectionStartMs = safeCues[section.firstCue]?.startMs ?? 0;
  const commentFull = `// ── ${section.label} ── ${trackTitle} · ${trackArtist}`;
  const commentChars = Math.max(3, Math.floor(commentFull.length * Math.min(1, Math.max(0, (syncMs - sectionStartMs) / 1400))));
  const headerLines = [
    { num: 1, text: `import { createLyricStream } from "./lrc-engine.js";`, color: "#c084fc", alpha: 0.85 },
    { num: 2, text: commentFull.slice(0, commentChars), color: "#7d8590", alpha: 0.95 },
    { num: 3, text: `const trackMeta = { artist: "${escapeJsString(trackArtist)}", cues: ${safeCues.length} };`, color: "#34d399", alpha: 0.9 },
    { num: 4, text: `async function ${section.fn}(trackMeta) {  // cue ${activeIndex >= 0 ? activeIndex + 1 : 0}/${safeCues.length} · ${formatClock(currentMs)}`, color: "#38bdf8", alpha: 0.96 },
  ];

  const streamTopY = padY + 252;
  const streamBottomY = padY + boxH - 196;
  const rowHeight = 58;
  const activeSlotOffset = 1.1; // Active cue sits near the middle of the visible stream

  const gutterXInner = gutterX + gutterW;
  const codeX = gutterXInner + 24;
  const maxCodeW = boxW - gutterW - 48;
  let activeLineCount = 0;

  // Render static top header lines
  headerLines.forEach((hl, i) => {
    const y = padY + 116 + i * 30;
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

  ctx.save();
  ctx.beginPath();
  ctx.rect(padX, padY + 238, boxW, boxH - 404);
  ctx.clip();
  for (let idx = startIdx; idx <= endIdx; idx++) {
    const cue = safeCues[idx];
    if (activeCue && idx > activeIndex && cue.startMs === activeCue.startMs) continue;
    const relPos = idx - anchorIndex - scrollFrac;
    const y = streamTopY + (relPos + activeSlotOffset) * rowHeight;

    if (y < streamTopY - rowHeight * 1.4 || y > streamBottomY + rowHeight * 1.1) {
      continue;
    }
    const activeY = streamTopY + activeSlotOffset * rowHeight;
    if (activeCue && idx !== activeIndex && y > activeY - 46 && y < activeY + 168) continue;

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
      ctx.fillRect(padX, y - 42, boxW, 196);
      ctx.fillStyle = "#f97316";
      ctx.fillRect(padX, y - 42, 5, 196);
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
      const activeBottomY = padY + boxH - 176;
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

      const entry = cueEntry(syncMs - currentCue.startMs);
      wrapped.forEach((line, lineIndex) => {
        const words = line.split(" ");
        let wx = codeX + 28;
        const wy = lyricTopY + lineIndex * lyricLineHeight + entry.dy;
        words.forEach((word, wi) => {
          const isLast = lineIndex === wrapped.length - 1 && wi === words.length - 1;
          const ww = ctx.measureText(word).width;
          ctx.save();
          ctx.globalAlpha *= entry.alpha;
          if (isLast && progressInCue < 1) {
            const pop = 0.92 + 0.16 * easeOutBack(Math.min(1, (syncMs - currentCue.startMs) / 280));
            ctx.translate(wx + ww / 2, wy);
            ctx.scale(pop, pop);
            ctx.textAlign = "center";
            ctx.fillStyle = "#ffffff";
            ctx.fillText(word, 0, 0);
          } else {
            ctx.fillStyle = "#fbbf24";
            ctx.fillText(word, wx, wy);
          }
          ctx.restore();
          wx += ww + ctx.measureText(" ").width;
        });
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

  ctx.restore();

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

  // ── Terminal panel: the code is "running" while the song plays ──
  const termY = padY + boxH - 166;
  const termH = 112;
  ctx.fillStyle = "#070b10";
  ctx.fillRect(padX, termY, boxW, termH);
  ctx.fillStyle = "#111a24";
  ctx.fillRect(padX, termY, boxW, 26);
  ctx.font = "bold 16px Consolas, 'Courier New', monospace";
  ctx.fillStyle = "#e5e7eb";
  ctx.fillText("TERMINAL", padX + 18, termY + 18);
  ctx.fillStyle = "#64748b";
  ctx.font = "16px Consolas, 'Courier New', monospace";
  ctx.fillText("node — zsh", padX + 128, termY + 18);
  const spinner = ["|", "/", "-", "\\"][Math.floor(currentMs / 140) % 4];
  ctx.fillStyle = "#22c55e";
  ctx.fillText(`${spinner} running ${section.file}`, padX + boxW - 250, termY + 18);
  const termScript = [
    { cmd: `$ npm run sing -- --file ${section.file}`, out: `> node player.js --sync lrc-ms` },
    { cmd: `$ node --test sync.spec.js`, out: `✓ sync.spec.js — drift 0ms (cue ${Math.max(1, activeIndex + 1)}/${safeCues.length})` },
    { cmd: `$ git commit -m "${section.label}: lyrics on beat"`, out: `[main ${(0x9f3a + Math.max(0, activeIndex) * 37).toString(16)}] 1 file changed` },
    { cmd: `$ npm run build`, out: `✓ built in ${(1.2 + (Math.max(0, activeIndex) % 5) * 0.3).toFixed(1)}s — 0 errors, 0 warnings` },
    { cmd: `$ curl -s localhost:3000/health`, out: `{"ok":true,"cue":${Math.max(0, activeIndex)},"t":"${formatClock(currentMs)}"}` },
  ];
  const stepMs = 3600;
  const step = Math.floor(currentMs / stepMs) % termScript.length;
  const stepAge = currentMs % stepMs;
  const prevStep = termScript[(step + termScript.length - 1) % termScript.length];
  const curStep = termScript[step];
  ctx.font = "19px Consolas, 'Courier New', monospace";
  const typedCmd = curStep.cmd.slice(0, Math.max(2, Math.floor(curStep.cmd.length * Math.min(1, stepAge / 1100))));
  ctx.fillStyle = "#475569";
  ctx.fillText(fitText(ctx, prevStep.cmd, boxW - 48), padX + 18, termY + 52);
  if (stepAge > 1300) {
    ctx.fillStyle = "#e5e7eb";
    ctx.fillText(fitText(ctx, curStep.cmd, boxW - 48), padX + 18, termY + 76);
    ctx.fillStyle = "#4ade80";
    ctx.fillText(fitText(ctx, curStep.out, boxW - 48), padX + 18, termY + 100);
  } else {
    ctx.fillStyle = "#3f6212";
    ctx.fillText(fitText(ctx, prevStep.out, boxW - 48), padX + 18, termY + 76);
    ctx.fillStyle = "#e5e7eb";
    ctx.fillText(typedCmd, padX + 18, termY + 100);
    if (Math.floor(currentMs / 350) % 2 === 0) {
      ctx.fillStyle = "#22c55e";
      ctx.fillRect(padX + 18 + ctx.measureText(typedCmd).width + 4, termY + 84, 9, 18);
    }
  }

  // ── VS Code style status bar ──
  const statusY = padY + boxH - 40;
  ctx.fillStyle = instrumental ? "#7c2d12" : "#14532d";
  ctx.fillRect(padX, statusY - 14, boxW, 30);
  ctx.font = "17px Consolas, 'Courier New', monospace";
  ctx.fillStyle = "#ecfdf5";
  const statusText = activeCue
    ? `branch: main*   ${section.file}   Ln ${headerLines.length + activeIndex + 1}, Col ${Math.round(syncMs) % 80}   cue ${activeIndex + 1}/${safeCues.length}   ${formatClock(activeCue.startMs)} → ${formatClock(activeCue.endMs)}   UTF-8   JavaScript`
    : `branch: main*   ${section.file}   ${instrumental ? "♪ INSTRUMENTAL / BEATS" : "IDLE"}   sync ${Math.round(syncMs)}ms   UTF-8   JavaScript`;
  ctx.fillText(fitText(ctx, statusText, boxW - 40), padX + 18, statusY + 6);

  // Progress bar aligned to actual audio duration (currentMs / totalMs)
  const barX = padX + 24;
  const barY = padY + boxH - 14;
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
    "-crf",
    "26",
    "-maxrate",
    "900k",
    "-bufsize",
    "1800k",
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
