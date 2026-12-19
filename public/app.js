const $ = (selector) => document.querySelector(selector);
const form = $('#search-form');
const queryInput = $('#query');
const clearQuery = $('#clear-query');
const searchFeedback = $('#search-feedback');
const renderFeedback = $('#render-feedback');
const trackPreview = $('#track-preview');
const renderPanel = $('#render-panel');
const progressPanel = $('#progress-panel');
const videoPanel = $('#video-panel');
const modeButtons = [...document.querySelectorAll('.mode-button')];
const customFields = $('#custom-fields');
const renderButton = $('#render-button');
const video = $('#result-video');
const themeSelect = $('#theme-select');
const themeDescription = $('#theme-description');
const previewCanvas = $('#theme-preview-canvas');
const previewToggle = $('#preview-toggle');
const previewThemeName = $('#preview-theme-name');
const previewCtx = previewCanvas?.getContext('2d');
let themeCatalog = [];
let previewPlaying = true;
let previewStartedAt = performance.now();
let selectedTrack = null;
let selectedMode = 'full';
let activeJob = null;
let pollTimer = null;

function previewTheme() {
  return themeCatalog.find((theme) => theme.id === themeSelect.value) || { id: themeSelect.value || 'code-editor', name: 'Code Editor', accentColor: '#fbbf24' };
}
function previewWrap(ctx, text, maxWidth) {
  const words = text.split(' ');
  const lines = [];
  let line = '';
  words.forEach((word) => {
    const next = line ? `${line} ${word}` : word;
    if (ctx.measureText(next).width > maxWidth && line) { lines.push(line); line = word; } else line = next;
  });
  if (line) lines.push(line);
  return lines;
}
function drawThemePreview(now) {
  if (!previewCtx) return;
  const theme = previewTheme();
  const ctx = previewCtx;
  const w = previewCanvas.width;
  const h = previewCanvas.height;
  const t = (now - previewStartedAt) / 1000;
  const id = theme.id;
  const accent = theme.accentColor || '#fbbf24';
  const gradient = ctx.createLinearGradient(0, 0, w, h);
  const palettes = {
    'minimal-studio': ['#f1eee8', '#d8d1c4'], 'typewriter-paper': ['#e9ddc4', '#cdbb9d'], 'newspaper-print': ['#e4dfd3', '#bfb6a4'],
    'cinematic-gold': ['#050505', '#24180b'], 'sunset-vaporwave': ['#1b1447', '#ff896c'], 'ocean-wave': ['#031a2a', '#08718a'],
    'comic-pop': ['#e94f37', '#f9b233'], 'retro-terminal': ['#020a05', '#06331a'], 'matrix-rain': ['#010503', '#032016'],
    'fire-ember': ['#120605', '#681b09'], 'aurora-glass': ['#051e2a', '#2d124e'], 'prism-gradient': ['#24135f', '#0e7884'],
  };
  const colors = palettes[id] || (id === 'code-editor' ? ['#07101c', '#12365a'] : ['#08111f', '#1c2850']);
  gradient.addColorStop(0, colors[0]); gradient.addColorStop(1, colors[1]); ctx.fillStyle = gradient; ctx.fillRect(0, 0, w, h);
  ctx.save();
  if (id === 'sunset-vaporwave') { ctx.strokeStyle = 'rgba(255,150,230,.35)'; for (let y = h * .68; y < h; y += 22) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); } for (let x = -w; x < w * 2; x += 72) { ctx.beginPath(); ctx.moveTo(w / 2, h * .62); ctx.lineTo(x, h); ctx.stroke(); } }
  if (id === 'ocean-wave') { ctx.fillStyle = 'rgba(72,220,220,.22)'; ctx.beginPath(); ctx.moveTo(0, h); for (let x = 0; x <= w; x += 10) ctx.lineTo(x, h * .72 + Math.sin(x / 70 + t * 1.5) * 24); ctx.lineTo(w, h); ctx.fill(); }
  if (['cyberpunk-neon', 'retro-terminal', 'matrix-rain', 'hud-telemetry', 'code-editor'].includes(id)) { ctx.strokeStyle = `${accent}35`; for (let y = 0; y < h; y += 8) { ctx.beginPath(); ctx.moveTo(0, y + ((t * 12) % 8)); ctx.lineTo(w, y + ((t * 12) % 8)); ctx.stroke(); } }
  if (id === 'matrix-rain') { ctx.fillStyle = '#65ff9a'; ctx.font = '16px monospace'; for (let x = 18; x < w; x += 30) ctx.fillText(String.fromCharCode(0x30a0 + ((x * 7) % 80)), x, ((t * (30 + x % 50) * 10 + x * 5) % h)); }
  if (id === 'fire-ember') { ctx.fillStyle = '#ff9b43'; for (let i = 0; i < 34; i += 1) { const x = (i * 83) % w; const y = h - ((t * (20 + i % 6) * 12 + i * 47) % (h * .85)); ctx.globalAlpha = .3 + (i % 5) / 10; ctx.beginPath(); ctx.arc(x, y, 2 + i % 4, 0, Math.PI * 2); ctx.fill(); } ctx.globalAlpha = 1; }
  if (id === 'vinyl-spin') { ctx.translate(150, h / 2); ctx.rotate(t * .7); ctx.fillStyle = '#111116'; ctx.beginPath(); ctx.arc(0, 0, 92, 0, Math.PI * 2); ctx.fill(); ctx.strokeStyle = '#393943'; for (let r = 22; r < 92; r += 18) { ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.stroke(); } ctx.fillStyle = accent; ctx.beginPath(); ctx.arc(0, 0, 10, 0, Math.PI * 2); ctx.fill(); ctx.translate(-150, -h / 2); }
  ctx.restore();
  const light = ['minimal-studio', 'typewriter-paper', 'newspaper-print'].includes(id);
  const panel = ['spotify-canvas', 'lo-fi-rain', 'aurora-glass', 'comic-pop', 'vinyl-spin'].includes(id);
  const x = panel ? w * .23 : w * .11; const y = panel ? h * .2 : h * .25; const panelW = panel ? w * .64 : w * .78;
  if (panel) { ctx.fillStyle = id === 'comic-pop' ? '#fff4c4' : 'rgba(4,10,18,.72)'; ctx.beginPath(); ctx.roundRect(x, y, panelW, h * .55, id === 'comic-pop' ? 4 : 20); ctx.fill(); ctx.strokeStyle = `${accent}99`; ctx.stroke(); }
  ctx.fillStyle = light ? '#6d5d4a' : accent; ctx.font = '11px monospace'; ctx.fillText(id === 'code-editor' ? '> LYRIC_MOTION / LIVE PREVIEW' : `${theme.name.toUpperCase()} / LIVE PREVIEW`, x, y - 18);
  ctx.fillStyle = light ? '#20242a' : '#fff'; ctx.globalAlpha = .96; ctx.font = id === 'comic-pop' ? 'bold 35px sans-serif' : 'bold 32px sans-serif'; ctx.textAlign = 'center';
  const lines = previewWrap(ctx, 'Feel the rhythm in motion', panelW - 46); lines.forEach((line, index) => ctx.fillText(line, w / 2, y + h * .2 + index * 42 + Math.sin(t * 2 + index) * (id === 'karaoke-bounce' ? 4 : 0)));
  ctx.globalAlpha = 1; ctx.textAlign = 'left'; ctx.fillStyle = accent; ctx.fillRect(x, h * .78, panelW * ((Math.sin(t * .8) + 1) / 2), 4); ctx.fillStyle = light ? '#6d5d4a' : 'rgba(255,255,255,.6)'; ctx.font = '10px monospace'; ctx.fillText('ANIMATED DEMO · NO RENDER REQUIRED', x, h * .88);
  if (previewPlaying) requestAnimationFrame(drawThemePreview);
}
function restartThemePreview() { previewStartedAt = performance.now(); if (!previewPlaying) { previewPlaying = true; previewToggle.textContent = 'Pause'; previewToggle.setAttribute('aria-pressed', 'true'); } requestAnimationFrame(drawThemePreview); }

function setFeedback(el, message, type = '') {
  el.textContent = message;
  el.className = `feedback ${type}`;
}
function show(el) { el.classList.remove('hidden'); }
function hide(el) { el.classList.add('hidden'); }
function formatDuration(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value <= 0) return 'duration unknown';
  const mins = Math.floor(value / 60);
  const secs = Math.round(value % 60).toString().padStart(2, '0');
  return `${mins}:${secs}`;
}
function parseTime(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  if (/^\d+(\.\d+)?$/.test(raw)) return Number(raw);
  const parts = raw.split(':').map(Number);
  if (parts.length === 2 && parts.every(Number.isFinite)) return parts[0] * 60 + parts[1];
  if (parts.length === 3 && parts.every(Number.isFinite)) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return NaN;
}
function getDurationHint(lyrics) {
  const trackDuration = Number(lyrics?.track?.durationSec) || null;
  const cues = Array.isArray(lyrics?.cues) ? lyrics.cues : [];
  const cueEnd = cues.length ? Math.ceil(Number(cues[cues.length - 1].endMs || 0) / 1000) + 15 : null;
  if (trackDuration && cueEnd && Math.abs(trackDuration - cueEnd) > 45) return cueEnd;
  return trackDuration || cueEnd || null;
}
function setBusy(button, busy, label) {
  button.disabled = busy;
  if (busy) button.dataset.original = button.innerHTML;
  button.innerHTML = busy ? `<span class="spinner"></span><span>${label}</span>` : button.dataset.original;
}
function addLog(text, active = false) {
  const log = $('#progress-log');
  let line = log.querySelector('.log-line');
  if (!line) {
    line = document.createElement('div');
    log.appendChild(line);
  }
  line.className = `log-line${active ? ' active' : ''}`;
  line.replaceChildren(document.createElement('span'), document.createTextNode(' ' + String(text)));
}
function updateProgress(status) {
  const stages = { queued: ['Queued in render lane', 12], fetching: ['Finding synchronized assets', 27], downloading: ['Preparing matched audio', 49], rendering: ['Drawing frames and encoding MP4', 76], done: ['Export complete', 100], failed: ['Render stopped', null] };
  const [label, percent] = stages[status] || ['Checking render status', 8];
  $('#progress-stage').textContent = label;
  if (status === 'failed') {
    $('#progress-percent').textContent = 'Failed';
  } else {
    $('#progress-percent').textContent = `${percent}%`;
    $('#progress-bar').style.width = `${percent}%`;
  }
  if (status === 'queued') addLog('Render accepted — waiting for an available worker', true);
  if (status === 'fetching') addLog('Syncing song metadata and timing cues', true);
  if (status === 'downloading') addLog('Downloading the clean audio source', true);
  if (status === 'rendering') addLog('Encoding the visual timeline into MP4', true);
}
function renderTrackPreview(data, musicData) {
  const lyricsTrack = data?.track || {};
  const track = musicData?.track || {};
  selectedTrack = { ...track, lyricsTrack, durationSec: Number(track.durationSec || lyricsTrack.durationSec || 0) };
  const title = track.title || lyricsTrack.trackName || queryInput.value.trim();
  const artist = track.artist || lyricsTrack.artistName || 'Matched audio';
  const duration = selectedTrack.durationSec ? formatDuration(selectedTrack.durationSec) : 'duration pending';
  trackPreview.innerHTML = `<div class="track-info"><div class="track-icon">♫</div><div><div class="track-title"></div><div class="track-meta"></div></div></div><div class="track-match">MATCH READY<br /><span></span></div>`;
  trackPreview.querySelector('.track-title').textContent = title;
  trackPreview.querySelector('.track-meta').textContent = `${artist} · ${duration}`;
  trackPreview.querySelector('.track-match span').textContent = musicData?.exactMatch ? 'duration aligned' : 'best available match';
  $('#source-duration').textContent = `Source duration · ${duration}`;
  show(trackPreview); show(renderPanel);
}
async function getJson(url, options) {
  const response = await fetch(url, options);
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload.error || payload.detail || `Request failed (${response.status})`);
    error.status = response.status;
    throw error;
  }
  return payload;
}
async function searchTrack(query) {
  const lyrics = await getJson(`/api/lyrics?q=${encodeURIComponent(query)}`);
  const durationHint = getDurationHint(lyrics);
  const music = await getJson(`/api/music/search?q=${encodeURIComponent(query)}${durationHint ? `&durationSec=${durationHint}` : ''}`);
  if (!music.found || !music.track) throw new Error(music.syncWarning || 'No matching audio track was found.');
  return { lyrics, music };
}
async function loadThemes() {
  const payload = await getJson('/api/themes');
  themeCatalog = payload.themes || [];
  themeSelect.innerHTML = '';
  payload.themes.forEach((theme) => {
    const option = document.createElement('option');
    option.value = theme.id;
    option.textContent = `${theme.name} · ${theme.category}`;
    themeSelect.appendChild(option);
  });
  themeSelect.value = 'code-editor';
  updateThemeDescription();
}
function updateThemeDescription() {
  const option = themeSelect.options[themeSelect.selectedIndex];
  const theme = previewTheme();
  const selected = option?.textContent || 'Code Editor · Original';
  themeDescription.textContent = `${theme.description || selected} · animated synchronized Canvas theme`;
  previewThemeName.textContent = theme.name || selected;
  restartThemePreview();
}
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const q = queryInput.value.trim();
  if (!q) return queryInput.focus();
  hide(renderPanel); hide(progressPanel); hide(videoPanel); hide(trackPreview);
  setFeedback(searchFeedback, 'Searching lyrics timing and matching audio…', 'loading');
  setBusy(form.querySelector('button[type="submit"]'), true, 'Searching…');
  $('#connection-status').innerHTML = '<i></i> Searching';
  try {
    let result;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        result = await searchTrack(q);
        break;
      } catch (error) {
        if (![502, 503, 504].includes(error.status) || attempt === 1) throw error;
        setFeedback(searchFeedback, 'Search provider is waking up — retrying…', 'loading');
        await new Promise((resolve) => setTimeout(resolve, 1200));
      }
    }
    const { lyrics, music } = result;
    renderTrackPreview(lyrics, music);
    setFeedback(searchFeedback, 'Track found. Choose a full video or frame a custom section.', 'success');
    $('#connection-status').innerHTML = '<i></i> Match ready';
  } catch (error) {
    setFeedback(searchFeedback, error.message, 'error');
    $('#connection-status').innerHTML = '<i></i> Needs attention';
  } finally { setBusy(form.querySelector('button[type="submit"]'), false); }
});
queryInput.addEventListener('input', () => { clearQuery.style.display = queryInput.value ? 'block' : 'none'; });
clearQuery.addEventListener('click', () => { queryInput.value = ''; clearQuery.style.display = 'none'; queryInput.focus(); });
modeButtons.forEach((button) => button.addEventListener('click', () => {
  selectedMode = button.dataset.mode;
  modeButtons.forEach((item) => item.classList.toggle('active', item === button));
  customFields.classList.toggle('hidden', selectedMode !== 'custom');
}));
themeSelect.addEventListener('change', updateThemeDescription);
previewToggle.addEventListener('click', () => { previewPlaying = !previewPlaying; previewToggle.textContent = previewPlaying ? 'Pause' : 'Play'; previewToggle.setAttribute('aria-pressed', String(previewPlaying)); if (previewPlaying) { previewStartedAt = performance.now(); requestAnimationFrame(drawThemePreview); } });
renderButton.addEventListener('click', async () => {
  if (!selectedTrack) return setFeedback(renderFeedback, 'Search for a track first.', 'error');
  const body = { q: queryInput.value.trim(), fps: Number($('#fps').value), quality: $('#quality').value, offsetMs: Number($('#offset').value) || 0, theme: themeSelect.value || 'code-editor' };
  if (selectedMode === 'custom') {
    const startSec = parseTime($('#start-time').value);
    const endSec = parseTime($('#end-time').value);
    if (!Number.isFinite(startSec) || startSec < 0) return setFeedback(renderFeedback, 'Enter a valid start time such as 0:30.', 'error');
    if (endSec !== null && (!Number.isFinite(endSec) || endSec <= startSec)) return setFeedback(renderFeedback, 'Stop time must be after the start time.', 'error');
    body.startSec = startSec;
    if (endSec !== null) body.endSec = endSec;
  }
  setFeedback(renderFeedback, 'Queueing your render…', 'loading');
  setBusy(renderButton, true, 'Queueing render…');
  hide(videoPanel); show(progressPanel); updateProgress('queued'); window.scrollTo({ top: progressPanel.offsetTop - 30, behavior: 'smooth' });
  try {
    const job = await getJson('/api/render', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    activeJob = job; addLog('Render session created', false); await pollJob(job.jobId);
  } catch (error) {
    updateProgress('failed'); addLog(error.message, true); setFeedback(renderFeedback, error.message, 'error');
  } finally { setBusy(renderButton, false); }
});
async function pollJob(jobId, transientFailures = 0) {
  if (pollTimer) clearTimeout(pollTimer);
  let job;
  try {
    job = await getJson(`/api/jobs/${encodeURIComponent(jobId)}`);
  } catch (error) {
    if ([502, 503, 504].includes(error.status) && transientFailures < 8) {
      $('#progress-stage').textContent = 'Connection hiccup — checking render again';
      $('#progress-time').textContent = `Retry ${transientFailures + 1}/8 · your render is still running`;
      addLog('Temporary connection issue — keeping the render alive', true);
      pollTimer = setTimeout(() => pollJob(jobId, transientFailures + 1), 2200);
      return;
    }
    throw error;
  }
  updateProgress(job.status);
  if (job.status === 'done') return showResult(job);
  if (job.status === 'failed') throw new Error(job.error || 'The render failed. Please try again.');
  pollTimer = setTimeout(() => pollJob(jobId).catch((error) => { updateProgress('failed'); addLog(error.message, true); setFeedback(renderFeedback, error.message, 'error'); setBusy(renderButton, false); }), 1800);
}
async function showResult(job) {
  const videoUrl = `/api/jobs/${encodeURIComponent(job.jobId)}/video`;
  $('#download-button').href = videoUrl;
  $('#video-name').textContent = `${selectedTrack?.title || queryInput.value} · MP4 export`;
  $('#video-details').textContent = `${formatDuration(job.meta?.durationSec)} · ${job.meta?.fps || $('#fps').value} fps · Ready to download`;
  $('#video-loading').classList.remove('hidden');
  const response = await fetch(`${videoUrl}?t=${Date.now()}`);
  if (!response.ok) throw new Error(`Video download failed (${response.status})`);
  const videoBlob = await response.blob();
  const browserVideoUrl = URL.createObjectURL(videoBlob);
  video.src = browserVideoUrl;
  $('#download-button').href = browserVideoUrl;
  $('#download-button').download = `${(selectedTrack?.title || queryInput.value || 'lyric-motion-export').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.mp4`;
  video.load();
  video.addEventListener('loadeddata', () => $('#video-loading').classList.add('hidden'), { once: true });
  video.addEventListener('error', () => { $('#video-loading').classList.add('hidden'); setFeedback(renderFeedback, 'The player could not load this MP4. Try the download button.', 'error'); }, { once: true });
  show(videoPanel); addLog('Video player is ready', false); window.scrollTo({ top: videoPanel.offsetTop - 25, behavior: 'smooth' });
}
video.addEventListener('waiting', () => $('#video-loading').classList.remove('hidden'));
video.addEventListener('playing', () => $('#video-loading').classList.add('hidden'));
loadThemes().then(() => requestAnimationFrame(drawThemePreview)).catch(() => { themeDescription.textContent = 'Code Editor · default theme'; requestAnimationFrame(drawThemePreview); });
