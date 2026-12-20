// Shared "life" layer for lyric themes: cheap deterministic motion helpers.
// Everything is a pure function of time so frames stay reproducible and the
// render cost stays flat (no shadowBlur storms, no per-frame allocations
// beyond a handful of particles).

export const clamp01 = (v) => Math.min(1, Math.max(0, v));

export function easeOutCubic(t) {
  const x = clamp01(t);
  return 1 - Math.pow(1 - x, 3);
}

export function easeOutBack(t) {
  const x = clamp01(t);
  const c = 1.70158;
  return 1 + (c + 1) * Math.pow(x - 1, 3) + c * Math.pow(x - 1, 2);
}

// Beat pulse: sharp attack on each beat, smooth decay. 120bpm default.
export function beatPulse(currentMs, bpm = 120) {
  const beatMs = 60000 / bpm;
  const phase = (currentMs % beatMs) / beatMs;
  return Math.pow(1 - phase, 2.2);
}

// Deterministic pseudo-random from an integer seed (stable across frames).
export function seeded(i, salt = 0) {
  const x = Math.sin(i * 127.1 + salt * 311.7) * 43758.5453;
  return x - Math.floor(x);
}

// Ambient drifting particles. mode: "rise" | "fall" | "drift".
export function drawParticles(ctx, { width, height, currentMs, color, count = 22, mode = "drift", alpha = 0.35, size = 2.4 }) {
  const t = currentMs / 1000;
  ctx.save();
  ctx.fillStyle = color;
  for (let i = 0; i < count; i += 1) {
    const rx = seeded(i, 1);
    const ry = seeded(i, 2);
    const speed = 0.012 + seeded(i, 3) * 0.03;
    let x = rx * width + Math.sin(t * 0.6 + i * 1.7) * 18;
    let y;
    if (mode === "rise") y = height - ((ry + t * speed) % 1) * height;
    else if (mode === "fall") y = ((ry + t * speed * 1.6) % 1) * height;
    else y = ry * height + Math.cos(t * 0.5 + i * 2.3) * 14;
    const twinkle = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(t * 2 + i * 2.9));
    ctx.globalAlpha = alpha * twinkle;
    ctx.beginPath();
    ctx.arc(x, y, size * (0.6 + seeded(i, 4) * 0.9), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

// Soft radial glow that breathes with the beat, centred behind the lyric.
export function drawBeatGlow(ctx, { width, height, currentMs, color, strength = 0.16, cy = 0.5 }) {
  // Cheap version: two flat ellipses instead of a full-screen gradient,
  // which was the single biggest per-frame cost in napi-canvas.
  const pulse = beatPulse(currentMs);
  ctx.save();
  ctx.fillStyle = color;
  const steps = 7;
  for (let i = steps; i >= 1; i -= 1) {
    const f = i / steps;
    ctx.globalAlpha = strength * (0.16 + pulse * 0.2) * (1 - f * 0.55);
    ctx.beginPath();
    ctx.ellipse(width / 2, height * cy, width * 0.42 * f * (1 + pulse * 0.04), height * 0.42 * f, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
  return pulse;
}

// Word timing inside a cue: words are spread across the cue span, each word
// pops (scale + lift) as it is "sung", then settles.
export function wordState(wordIndex, wordCount, cueProgress) {
  if (wordCount <= 0) return { alpha: 1, scale: 1, lift: 0, active: false, sung: true };
  const start = wordIndex / wordCount;
  const span = 1 / wordCount;
  const local = (cueProgress - start) / span; // 0..1 while this word sings
  if (local < 0) return { alpha: 0.48, scale: 0.96, lift: 0, active: false, sung: false };
  if (local >= 1) return { alpha: 0.92, scale: 1, lift: 0, active: false, sung: true };
  const pop = easeOutBack(Math.min(1, local * 2.2));
  return {
    alpha: 1,
    scale: 0.9 + 0.22 * pop,
    lift: -6 * Math.sin(clamp01(local) * Math.PI),
    active: true,
    sung: true,
  };
}

// Entry transition for a fresh cue: slide up + fade in over ~320ms.
export function cueEntry(cueAgeMs) {
  const t = clamp01(cueAgeMs / 320);
  return { alpha: easeOutCubic(t), dy: (1 - easeOutCubic(t)) * 26 };
}
