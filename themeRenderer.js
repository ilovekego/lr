import fs from "node:fs";
import path from "node:path";
import { runFfmpeg } from "./ffmpegRunner.js";
import { createCanvas } from "@napi-rs/canvas";
import { beatPulse, cueEntry, drawBeatGlow, drawParticles, seeded, wordState } from "./lifeLayer.js";

const WIDTH = 1280;
const HEIGHT = 720;

export const THEME_CATALOG = [
  { id: "code-editor", name: "Code Editor", description: "Developer console lyric stream", accentColor: "#fbbf24", category: "Original" },
  { id: "cyberpunk-neon", name: "Cyberpunk Neon", description: "Glowing magenta and cyan scanlines", accentColor: "#ff3fd4", category: "Neon" },
  { id: "retro-terminal", name: "Retro Terminal", description: "Phosphor green CRT typewriter", accentColor: "#7dff75", category: "Terminal" },
  { id: "minimal-studio", name: "Minimal Studio", description: "Editorial matte typography", accentColor: "#20242a", category: "Editorial" },
  { id: "cinematic-gold", name: "Cinematic Gold", description: "Warm widescreen movie subtitles", accentColor: "#e8b86a", category: "Cinematic" },
  { id: "sunset-vaporwave", name: "Sunset Vaporwave", description: "Retro gradient horizon and grid", accentColor: "#ff8bd8", category: "Retro" },
  { id: "spotify-canvas", name: "Spotify Canvas", description: "Rounded cards and color wash", accentColor: "#7dff9b", category: "Cards" },
  { id: "karaoke-bounce", name: "Karaoke Bounce", description: "Energetic progress-fill lyrics", accentColor: "#ffe45e", category: "Kinetic" },
  { id: "lo-fi-rain", name: "Lo-fi Rain", description: "Cozy glass card in midnight rain", accentColor: "#9bb9ff", category: "Atmospheric" },
  { id: "matrix-rain", name: "Matrix Rain", description: "Falling green character columns", accentColor: "#65ff9a", category: "Tech" },
  { id: "polaroid-film", name: "Polaroid Film", description: "Sepia film frame with grain", accentColor: "#e0bb80", category: "Film" },
  { id: "blueprint-tech", name: "Blueprint Tech", description: "Architectural grid and ruler", accentColor: "#d5f4ff", category: "Tech" },
  { id: "aurora-glass", name: "Aurora Glass", description: "Emerald violet glass gradients", accentColor: "#b9ffd5", category: "Atmospheric" },
  { id: "comic-pop", name: "Comic Pop", description: "Halftone impact cards", accentColor: "#ffef4a", category: "Pop" },
  { id: "vinyl-spin", name: "Vinyl Spin", description: "Rotating record and lyric column", accentColor: "#f4d18b", category: "Music" },
  { id: "typewriter-paper", name: "Typewriter Paper", description: "Warm paper and ink reveal", accentColor: "#23201b", category: "Editorial" },
  { id: "hud-telemetry", name: "HUD Telemetry", description: "Sci-fi brackets and radar sweep", accentColor: "#6ff5ff", category: "Tech" },
  { id: "prism-gradient", name: "Prism Gradient", description: "Iridescent kinetic typography", accentColor: "#ffffff", category: "Gradient" },
  { id: "newspaper-print", name: "Newspaper Print", description: "Broadsheet columns and ink", accentColor: "#141414", category: "Editorial" },
  { id: "fire-ember", name: "Fire Ember", description: "Rising embers and crimson glow", accentColor: "#ff9b43", category: "Atmospheric" },
  { id: "ocean-wave", name: "Ocean Wave", description: "Layered teal sine waves", accentColor: "#9bffff", category: "Atmospheric" },
];

const THEMES = new Map(THEME_CATALOG.map((theme) => [theme.id, theme]));

function clock(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}
function titleOf(track) { return track?.title || track?.trackName || track?.name || "Track"; }
function artistOf(track) { return track?.artist || track?.artistName || "ARTIST"; }
function activeCue(cues, time) {
  for (let i = 0; i < cues.length; i += 1) {
    if (time >= cues[i].startMs && time < cues[i].endMs) {
      let end = i + 1;
      while (end < cues.length && cues[end].startMs === cues[i].startMs) end += 1;
      return { index: i, cue: { ...cues[i], text: cues.slice(i, end).map((x) => x.text).join(" "), endMs: Math.max(...cues.slice(i, end).map((x) => x.endMs)) } };
    }
  }
  let index = -1;
  cues.forEach((cue, i) => { if (time >= cue.startMs) index = i; });
  return { index, cue: null };
}
function wrap(ctx, text, maxWidth) {
  const words = String(text || "").split(/\s+/).filter(Boolean);
  const lines = [];
  let line = "";
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(next).width > maxWidth) { lines.push(line); line = word; } else line = next;
  }
  if (line) lines.push(line);
  return lines.length ? lines : [""];
}
function rounded(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); ctx.fill(); }
function gradient(ctx, colors, angle = 0) {
  const x = Math.cos(angle) * WIDTH; const y = Math.sin(angle) * HEIGHT;
  const g = ctx.createLinearGradient(WIDTH / 2 - x / 2, HEIGHT / 2 - y / 2, WIDTH / 2 + x / 2, HEIGHT / 2 + y / 2);
  colors.forEach((color, index) => g.addColorStop(index / Math.max(1, colors.length - 1), color));
  return g;
}
function dots(ctx, color, gap = 24, alpha = 0.18) {
  ctx.fillStyle = color;
  for (let y = 0; y < HEIGHT; y += gap) for (let x = 0; x < WIDTH; x += gap) { ctx.globalAlpha = alpha; ctx.fillRect(x, y, 2, 2); }
  ctx.globalAlpha = 1;
}
function waves(ctx, color, base, amplitude, speed, time) {
  ctx.beginPath();
  ctx.moveTo(0, HEIGHT);
  for (let x = 0; x <= WIDTH; x += 12) ctx.lineTo(x, base + Math.sin(x / 100 + time * speed) * amplitude);
  ctx.lineTo(WIDTH, HEIGHT); ctx.closePath(); ctx.fillStyle = color; ctx.fill();
}
function drawBackground(ctx, id, t, accent) {
  const p = t / 1000;
  if (id === "minimal-studio") { ctx.fillStyle = "#f1eee8"; ctx.fillRect(0, 0, WIDTH, HEIGHT); return; }
  if (id === "typewriter-paper") { ctx.fillStyle = "#e9ddc4"; ctx.fillRect(0, 0, WIDTH, HEIGHT); dots(ctx, "#5a4934", 18, 0.07); return; }
  if (id === "newspaper-print") { ctx.fillStyle = "#e4dfd3"; ctx.fillRect(0, 0, WIDTH, HEIGHT); dots(ctx, "#171717", 14, 0.07); return; }
  if (id === "cinematic-gold") { ctx.fillStyle = "#050505"; ctx.fillRect(0, 0, WIDTH, HEIGHT); ctx.fillStyle = "#19110a"; ctx.fillRect(0, 80, WIDTH, 560); return; }
  if (id === "sunset-vaporwave") { ctx.fillStyle = gradient(ctx, ["#1b1447", "#8c327c", "#ff9a63"], Math.PI / 2); ctx.fillRect(0, 0, WIDTH, HEIGHT); const sunR = 118 + beatPulse(t) * 7; const sg = ctx.createLinearGradient(0, 410 - sunR, 0, 410 + sunR); sg.addColorStop(0, "#ffd319"); sg.addColorStop(1, "#ff2975"); ctx.fillStyle = sg; ctx.beginPath(); ctx.arc(WIDTH / 2, 410, sunR, Math.PI, 0); ctx.fill(); ctx.fillStyle = "rgba(27,20,71,.85)"; for (let i = 0; i < 4; i += 1) ctx.fillRect(WIDTH / 2 - sunR, 352 + i * 16 + ((p * 14) % 16), sunR * 2, 5); for (let y = 430 + ((p * 42) % 24); y < HEIGHT; y += 24) { ctx.strokeStyle = "rgba(255,143,222,.35)"; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(WIDTH, y); ctx.stroke(); } for (let x = -WIDTH; x < WIDTH * 2; x += 90) { ctx.strokeStyle = "rgba(105,231,255,.26)"; ctx.beginPath(); ctx.moveTo(WIDTH / 2, 410); ctx.lineTo(x, HEIGHT); ctx.stroke(); } return; }
  if (id === "ocean-wave") { ctx.fillStyle = gradient(ctx, ["#031a2a", "#07526a"], Math.PI / 2); ctx.fillRect(0, 0, WIDTH, HEIGHT); waves(ctx, "rgba(75,212,212,.20)", 520, 28, 1.2, p); waves(ctx, "rgba(20,125,152,.35)", 580, 34, .8, p + 1); return; }
  const colors = {
    "cyberpunk-neon": ["#09021b", "#1d0738", "#061a2b"], "retro-terminal": ["#020a05", "#051b0d"], "spotify-canvas": ["#08140f", "#183e2c"], "lo-fi-rain": ["#091124", "#1a2445"], "matrix-rain": ["#010503", "#032016"], "polaroid-film": ["#33271d", "#8c6441"], "blueprint-tech": ["#0b3b69", "#126b93"], "aurora-glass": ["#051e2a", "#2d124e", "#074d4a"], "comic-pop": ["#e94f37", "#f9b233"], "vinyl-spin": ["#070709", "#202027"], "hud-telemetry": ["#04151b", "#082d35"], "prism-gradient": ["#24135f", "#0e7884", "#8a255f"], "fire-ember": ["#120605", "#4b1507"],
  }[id] || ["#08111f", "#102944"];
  ctx.fillStyle = gradient(ctx, colors, 0.7 + Math.sin(p * .2) * .15); ctx.fillRect(0, 0, WIDTH, HEIGHT);
  if (["cyberpunk-neon", "retro-terminal", "matrix-rain", "hud-telemetry"].includes(id)) { ctx.strokeStyle = `${accent}28`; ctx.beginPath(); for (let y = 0; y < HEIGHT; y += 12) { ctx.moveTo(0, y + (p * 12) % 12); ctx.lineTo(WIDTH, y + (p * 12) % 12); } ctx.stroke(); const sweepY = ((p * 130) % (HEIGHT + 240)) - 120; ctx.fillStyle = `${accent}14`; ctx.fillRect(0, sweepY - 55, WIDTH, 110); ctx.fillStyle = `${accent}22`; ctx.fillRect(0, sweepY - 18, WIDTH, 36); }
  if (id === "blueprint-tech") { ctx.strokeStyle = "rgba(186,239,255,.18)"; for (let x = 0; x < WIDTH; x += 48) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, HEIGHT); ctx.stroke(); } for (let y = 0; y < HEIGHT; y += 48) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(WIDTH, y); ctx.stroke(); } }
  if (id === "comic-pop") dots(ctx, "#23131d", 18, .20);
  if (id === "aurora-glass" || id === "prism-gradient") { ctx.globalAlpha = .25; for (let i = 0; i < 5; i += 1) { ctx.fillStyle = i % 2 ? "#74ffd3" : "#e86dff"; ctx.beginPath(); ctx.ellipse(180 + i * 260 + Math.sin(p + i) * 80, 180 + Math.cos(p * .7 + i) * 100, 180, 90, i, 0, Math.PI * 2); ctx.fill(); } ctx.globalAlpha = 1; }
  if (id === "fire-ember") { for (let i = 0; i < 45; i += 1) { const x = (i * 83) % WIDTH; const y = HEIGHT - ((p * (18 + i % 7) * 20 + i * 47) % 540); ctx.fillStyle = `rgba(255,${100 + i % 80},50,.${30 + i % 50})`; ctx.beginPath(); ctx.arc(x, y, 2 + i % 4, 0, Math.PI * 2); ctx.fill(); } }
  if (id === "matrix-rain") { ctx.font = "18px monospace"; ctx.fillStyle = "#55ff9a"; for (let x = 20; x < WIDTH; x += 34) { const y = (p * (30 + (x % 70)) * 10 + x * 4) % HEIGHT; ctx.globalAlpha = .25; ctx.fillText(String.fromCharCode(0x30a0 + (x % 80)), x, y); } ctx.globalAlpha = 1; }
}
function drawThemeFrame(ctx, { theme, cues, currentMs, syncMs, totalMs, track }) {
  const id = theme.id; const accent = theme.accentColor; const { cue, index } = activeCue(cues, syncMs); const title = titleOf(track); const artist = artistOf(track); const p = currentMs / 1000;
  drawBackground(ctx, id, currentMs, accent);
  // --- life layer: ambient motion per theme (cheap, deterministic) ---
  const lightTheme = ["minimal-studio", "typewriter-paper", "newspaper-print", "comic-pop"].includes(id);
  if (!lightTheme && id !== "cinematic-gold") drawBeatGlow(ctx, { width: WIDTH, height: HEIGHT, currentMs, color: accent, strength: id === "cyberpunk-neon" ? 0.15 : 0.1 });
  if (["cyberpunk-neon", "aurora-glass", "prism-gradient", "spotify-canvas", "karaoke-bounce", "hud-telemetry", "blueprint-tech"].includes(id)) drawParticles(ctx, { width: WIDTH, height: HEIGHT, currentMs, color: accent, count: 14, alpha: 0.32 });
  if (id === "ocean-wave") drawParticles(ctx, { width: WIDTH, height: HEIGHT, currentMs, color: "#b9ffff", count: 26, mode: "rise", alpha: 0.4, size: 3 });
  if (id === "fire-ember") drawBeatGlow(ctx, { width: WIDTH, height: HEIGHT, currentMs, color: "#ff6a00", strength: 0.2, cy: 0.85 });
  if (id === "comic-pop") { ctx.save(); ctx.translate(WIDTH / 2, 355); ctx.rotate(p * 0.05); ctx.fillStyle = "rgba(255,255,255,.13)"; for (let i = 0; i < 12; i += 1) { ctx.rotate(Math.PI / 6); ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(760, -46); ctx.lineTo(760, 46); ctx.closePath(); ctx.fill(); } ctx.restore(); }
  if (id === "spotify-canvas") { const bars = 28; for (let i = 0; i < bars; i += 1) { const h = 14 + Math.abs(Math.sin(p * 3.1 + i * 1.35)) * (34 + beatPulse(currentMs) * 30); ctx.fillStyle = i % 3 ? "rgba(125,255,155,.5)" : "rgba(255,255,255,.55)"; rounded(ctx, 360 + i * 20, 618 - h, 11, h, 5); } }
  if (id === "cinematic-gold") { const sx = ((p * 90) % (WIDTH + 500)) - 250; const sh = ctx.createLinearGradient(sx - 160, 0, sx + 160, 0); sh.addColorStop(0, "rgba(0,0,0,0)"); sh.addColorStop(.5, "rgba(232,184,106,.10)"); sh.addColorStop(1, "rgba(0,0,0,0)"); ctx.fillStyle = sh; ctx.fillRect(0, 80, WIDTH, 560); drawParticles(ctx, { width: WIDTH, height: HEIGHT, currentMs, color: "#e8b86a", count: 18, mode: "drift", alpha: 0.3, size: 2 }); }
  if (id === "polaroid-film") { ctx.fillStyle = "#fff"; for (let i = 0; i < 60; i += 1) { ctx.globalAlpha = seeded(i, Math.floor(currentMs / 90)) * 0.14; ctx.fillRect(seeded(i, 7) * WIDTH, seeded(i, 8) * HEIGHT, 2, 2); } ctx.globalAlpha = 1; }
  if (id === "hud-telemetry") { const a = p * 0.9; ctx.strokeStyle = `${accent}88`; ctx.beginPath(); ctx.moveTo(1080, 150); ctx.lineTo(1080 + Math.cos(a) * 70, 150 + Math.sin(a) * 70); ctx.stroke(); for (let i = 0; i < 4; i += 1) { const ba = seeded(i, 11) * Math.PI * 2; const br = 18 + seeded(i, 12) * 46; const fade = Math.max(0, 1 - Math.abs(((a - ba) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2)) / 1.6); ctx.globalAlpha = fade; ctx.fillStyle = accent; ctx.beginPath(); ctx.arc(1080 + Math.cos(ba) * br, 150 + Math.sin(ba) * br, 3.5, 0, Math.PI * 2); ctx.fill(); } ctx.globalAlpha = 1; }
  if (id === "blueprint-tech") { const dx = 110 + ((p * 160) % 1060); ctx.strokeStyle = "rgba(213,244,255,.5)"; ctx.beginPath(); ctx.moveTo(dx, 640); ctx.lineTo(dx, 668); ctx.stroke(); ctx.fillStyle = accent; ctx.beginPath(); ctx.arc(dx, 654, 4 + beatPulse(currentMs) * 2, 0, Math.PI * 2); ctx.fill(); }
  if (id === "vinyl-spin") { ctx.save(); ctx.strokeStyle = "#3a3a44"; ctx.lineWidth = 7; ctx.beginPath(); ctx.moveTo(430, 130); ctx.lineTo(300, 300); ctx.stroke(); ctx.fillStyle = accent; ctx.beginPath(); ctx.arc(430, 130, 13, 0, Math.PI * 2); ctx.fill(); ctx.restore(); }
  if (id === "vinyl-spin") { ctx.save(); ctx.translate(220, 360); ctx.rotate(p * .7); ctx.fillStyle = "#111116"; ctx.beginPath(); ctx.arc(0, 0, 170, 0, Math.PI * 2); ctx.fill(); for (let r = 30; r < 170; r += 28) { ctx.strokeStyle = "#292932"; ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.stroke(); } ctx.fillStyle = accent; ctx.beginPath(); ctx.arc(0, 0, 16, 0, Math.PI * 2); ctx.fill(); ctx.restore(); }
  if (id === "lo-fi-rain") { ctx.strokeStyle = "rgba(171,198,255,.30)"; ctx.lineWidth = 1.6; ctx.beginPath(); for (let i = 0; i < 70; i += 1) { const rx = seeded(i, 21) * (WIDTH + 200) - 100; const ry = ((seeded(i, 22) + p * (0.55 + seeded(i, 23) * 0.5)) % 1) * (HEIGHT + 60) - 30; ctx.moveTo(rx, ry); ctx.lineTo(rx - 9, ry + 34); } ctx.stroke(); ctx.lineWidth = 1; }
  if (id === "polaroid-film") { ctx.fillStyle = "#f0dfbd"; ctx.fillRect(120, 70, 1040, 580); ctx.fillStyle = "#34271e"; ctx.fillRect(170, 120, 940, 430); ctx.strokeStyle = "#dab889"; ctx.strokeRect(170, 120, 940, 430); }
  const panel = ["spotify-canvas", "lo-fi-rain", "aurora-glass", "comic-pop", "vinyl-spin"].includes(id);
  const x = panel ? 330 : id === "minimal-studio" || id === "typewriter-paper" || id === "newspaper-print" ? 110 : 150;
  const y = panel ? 160 : id === "cinematic-gold" ? 220 : 180;
  const w = panel ? 820 : 1020;
  if (panel) { ctx.fillStyle = id === "comic-pop" ? "#fff4c4" : "rgba(4,10,18,.68)"; rounded(ctx, x, y, w, 390, id === "comic-pop" ? 4 : 28); ctx.strokeStyle = `${accent}99`; ctx.lineWidth = id === "comic-pop" ? 8 : 2; ctx.stroke(); }
  if (id === "hud-telemetry") { ctx.strokeStyle = accent; ctx.lineWidth = 2; ctx.strokeRect(84, 84, WIDTH - 168, HEIGHT - 168); ctx.beginPath(); ctx.arc(1080, 150, 70, p, p + Math.PI * 1.6); ctx.stroke(); ctx.fillStyle = accent; ctx.font = "18px monospace"; ctx.fillText(`SYNC ${Math.round(syncMs)}ms  /  ${clock(totalMs)}`, 92, 112); }
  if (id === "blueprint-tech") { ctx.fillStyle = accent; ctx.font = "18px monospace"; ctx.fillText("LYRIC DRAFT / SCALE 01:01", 86, 92); ctx.fillText(`FRAME ${clock(currentMs)}  CUE ${Math.max(0, index + 1)}`, 980, 92); }
  if (id === "newspaper-print") { ctx.strokeStyle = "#171717"; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(640, 100); ctx.lineTo(640, 620); ctx.stroke(); }
  if (id === "minimal-studio" || id === "typewriter-paper" || id === "newspaper-print") { ctx.fillStyle = "#8c7960"; ctx.font = "18px sans-serif"; ctx.fillText(`${artist.toUpperCase()}  /  ${title}`, x, 110); ctx.fillRect(x, 130, 160, 4); }
  if (id === "cinematic-gold") { ctx.fillStyle = accent; ctx.font = "20px serif"; ctx.fillText(`${artist.toUpperCase()}  —  ${title}`, 110, 120); ctx.fillStyle = "#3a2814"; ctx.fillRect(100, 590, 1080, 2); }
  if (id === "retro-terminal" || id === "typewriter-paper") { ctx.fillStyle = accent; ctx.font = "18px monospace"; ctx.fillText(id === "retro-terminal" ? `> PLAYING ${title}` : `TRACK: ${title}`, x, 105); }
  // Instrumental gap (intro / beat break / outro): show beats, not a blank
  // or slow-stretched lyric. Cue ends are capped in lyricsService.
  let instrumental = false;
  if (!cue && cues.length) {
    const next = cues.find((c) => c.startMs > syncMs) || null;
    const prev = [...cues].reverse().find((c) => c.endMs <= syncMs) || null;
    const gapStart = prev ? prev.endMs : 0;
    instrumental = next ? next.startMs - gapStart >= 3000 && (prev || next.startMs >= 4000) : Boolean(prev);
  }
  const beatDots = [0, 1, 2, 3].map((i) => (i === Math.floor(currentMs / 450) % 4 ? "●" : "○")).join(" ");
  const lyricText = cue?.text || (instrumental ? `♪ Instrumental ♪\n${beatDots}` : "");
  const progress = cue ? Math.max(0, Math.min(1, (syncMs - cue.startMs) / Math.max(1, cue.endMs - cue.startMs))) : 0;
  ctx.font = id === "comic-pop" ? "bold 58px sans-serif" : id === "cinematic-gold" ? "52px Georgia, serif" : id === "typewriter-paper" || id === "retro-terminal" ? "bold 44px monospace" : "bold 56px sans-serif";
  const lines = instrumental && !cue ? ["♪ Instrumental ♪", beatDots] : wrap(ctx, lyricText, w - 100);
  const lineH = id === "comic-pop" ? 70 : 66;
  const entry = cue ? cueEntry(syncMs - cue.startMs) : { alpha: 1, dy: 0 };
  const startY = y + 170 - ((lines.length - 1) * lineH) / 2 + entry.dy;
  const baseColor = id === "minimal-studio" || id === "typewriter-paper" || id === "newspaper-print" ? "#20242a" : id === "comic-pop" ? "#23131d" : accent;
  const activeColor = { "minimal-studio": "#b45309", "typewriter-paper": "#92400e", "newspaper-print": "#b91c1c", "comic-pop": "#e94f37", "cinematic-gold": "#ffd98a" }[id] || "#ffffff";
  const flicker = id === "cyberpunk-neon" && seeded(Math.floor(currentMs / 90), 31) > 0.93 ? 0.55 : 1;
  const totalWords = lines.reduce((n, line) => n + line.split(/\s+/).filter(Boolean).length, 0);
  let wordCursor = 0;
  lines.forEach((line, lineIndex) => {
    const yy = startY + lineIndex * lineH + Math.sin(p * 2 + lineIndex) * (id === "karaoke-bounce" ? 5 : 1.5);
    if (instrumental && !cue) {
      ctx.textAlign = "center";
      ctx.fillStyle = baseColor;
      ctx.globalAlpha = 0.95 * flicker;
      const pop = lineIndex === 1 ? 1 + beatPulse(currentMs) * 0.14 : 1;
      ctx.save(); ctx.translate(WIDTH / 2, yy); ctx.scale(pop, pop); ctx.fillText(line, 0, 0); ctx.restore();
      ctx.globalAlpha = 1;
      return;
    }
    // Word-by-word pop: each word lights up + lifts as it is sung.
    const words = line.split(/\s+/).filter(Boolean);
    const spaceW = ctx.measureText(" ").width;
    const widths = words.map((word) => ctx.measureText(word).width);
    const lineW = widths.reduce((a, b) => a + b, 0) + spaceW * Math.max(0, words.length - 1);
    let wx = WIDTH / 2 - lineW / 2;
    ctx.textAlign = "left";
    words.forEach((word, wi) => {
      const st = wordState(wordCursor, totalWords, progress);
      wordCursor += 1;
      ctx.save();
      ctx.globalAlpha = (cue ? entry.alpha : 0.35) * st.alpha * flicker;
      ctx.translate(wx + widths[wi] / 2, yy + st.lift);
      ctx.scale(st.scale, st.scale);
      ctx.textAlign = "center";
      if (st.active) { ctx.fillStyle = activeColor; ctx.globalAlpha *= 0.35; ctx.fillText(word, 0, 3); ctx.globalAlpha /= 0.35; }
      ctx.fillStyle = st.active ? activeColor : baseColor;
      ctx.fillText(word, 0, 0);
      ctx.restore();
      wx += widths[wi] + spaceW;
    });
    if (id === "karaoke-bounce") {
      ctx.save(); ctx.beginPath(); ctx.rect(0, yy + 10, WIDTH, 5); ctx.clip();
      ctx.fillStyle = "rgba(255,255,255,.22)"; ctx.fillRect(WIDTH / 2 - lineW / 2, yy + 12, lineW, 5);
      ctx.fillStyle = accent; ctx.fillRect(WIDTH / 2 - lineW / 2, yy + 12, lineW * progress, 5);
      ctx.restore();
    }
  });
  ctx.textAlign = "left";
  if (id === "matrix-rain" || id === "cyberpunk-neon" || id === "hud-telemetry") { ctx.fillStyle = accent; ctx.fillRect(150, 570, 980 * (currentMs / Math.max(1, totalMs)), 4); }
  if (id === "retro-terminal" || id === "typewriter-paper") { if (Math.floor(currentMs / 400) % 2 === 0) { ctx.fillStyle = accent; ctx.fillRect(x, startY + lines.length * lineH + 16, 22, 34); } }
  if (id === "minimal-studio" || id === "newspaper-print") { ctx.fillStyle = id === "minimal-studio" ? "#b45309" : "#b91c1c"; ctx.fillRect(x, 620, (WIDTH - x * 2) * (currentMs / Math.max(1, totalMs)), 4); }
  if (id === "vinyl-spin") { ctx.fillStyle = "#aaa"; ctx.font = "16px monospace"; ctx.fillText(`${artist}  ·  ${title}  ·  ${clock(currentMs)}`, 420, 610); }
  if (id === "ocean-wave") { ctx.fillStyle = accent; ctx.font = "18px sans-serif"; ctx.fillText(`${artist} — ${title}`, 76, 92); }
  if (id === "prism-gradient") { ctx.strokeStyle = "rgba(255,255,255,.45)"; ctx.strokeRect(90, 90, 1100, 540); }
  if (id === "polaroid-film") { ctx.fillStyle = "#3b2b22"; ctx.font = "italic 22px cursive"; ctx.fillText(`${title}  ·  ${clock(currentMs)}`, 180, 610); }
}

export function getTheme(themeId = "code-editor") { return THEMES.get(themeId) || THEMES.get("code-editor"); }

export async function renderThemeLyricVideo({ theme = "code-editor", cues, track, audioPath, outputPath, durationSec, fps = 15, offsetMs = 0, startSec = 0, endSec = null }) {
  if (theme === "code-editor") {
    const { renderCodeEditorLyricVideo } = await import("./videoRenderer.js");
    return renderCodeEditorLyricVideo({ cues, track, audioPath, outputPath, durationSec, fps, offsetMs, startSec, endSec });
  }
  fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
  const selected = getTheme(theme);
  const safeStart = Math.max(0, Number(startSec) || 0);
  const requestedEnd = endSec === null || endSec === undefined ? null : Number(endSec);
  const totalSec = Math.max(1, requestedEnd !== null ? requestedEnd - safeStart : Number(durationSec) || Number(track?.durationSec) || 60);
  const canvas = createCanvas(WIDTH, HEIGHT); const ctx = canvas.getContext("2d");
  const args = ["-y", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${WIDTH}x${HEIGHT}`, "-r", String(fps), "-i", "pipe:0", "-ss", String(safeStart), "-i", audioPath, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "veryfast", "-crf", "26", "-maxrate", "900k", "-bufsize", "1800k", "-c:a", "aac", "-b:a", "128k", "-t", String(totalSec), "-shortest", outputPath];
  const totalFrames = Math.ceil(totalSec * fps);
  function* frames() {
    for (let frame = 0; frame < totalFrames; frame += 1) {
      const currentMs = frame / fps * 1000;
      const syncMs = Math.max(0, safeStart * 1000 + currentMs - offsetMs);
      drawThemeFrame(ctx, { theme: selected, cues: Array.isArray(cues) ? cues : [], currentMs, syncMs, totalMs: totalSec * 1000, track });
      yield canvas.data();
    }
  }
  await runFfmpeg(args, frames());
  return { outputPath, durationSec: totalSec, fps, offsetMs, startSec: safeStart, endSec: requestedEnd, frames: totalFrames, theme: selected.id };
}
