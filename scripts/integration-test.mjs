#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const baseUrl = (process.env.BASE_URL || 'http://127.0.0.1:3000').replace(/\/$/, '');
const query = process.env.QUERY || 'We Live We Love We Lie';
const startSec = Number(process.env.START_SEC || 10);
const endSec = Number(process.env.END_SEC || 15);
const theme = process.env.THEME || 'code-editor';
const output = path.resolve(process.env.OUTPUT || `/tmp/${query.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-integration.mp4`);

async function request(endpoint, options = {}) {
  const response = await fetch(`${baseUrl}${endpoint}`, options);
  const text = await response.text();
  let body;
  try { body = JSON.parse(text); } catch { body = text; }
  if (!response.ok) throw new Error(`${options.method || 'GET'} ${endpoint} -> HTTP ${response.status}: ${body?.error || text}`);
  return body;
}

function check(condition, message) {
  if (!condition) throw new Error(`CHECK FAILED: ${message}`);
  console.log(`PASS  ${message}`);
}

console.log(`Testing ${baseUrl} with “${query}”`);
const themePayload = await request('/api/themes');
check(Array.isArray(themePayload.themes) && themePayload.themes.length === 21, 'theme catalog returns all 21 themes');
check(themePayload.themes.some((item) => item.id === theme), `selected theme is available: ${theme}`);
const html = await (await fetch(`${baseUrl}/`)).text();
check(html.includes('Lyric Motion Studio'), 'root page loads the frontend');
check(html.includes('/app.js') && html.includes('/styles.css'), 'frontend assets are linked');

const lyrics = await request(`/api/lyrics?q=${encodeURIComponent(query)}`);
check(lyrics.found === true, 'lyrics search finds the required song');
check(Array.isArray(lyrics.cues), 'lyrics response contains timing cues for rendering');

const music = await request(`/api/music/search?q=${encodeURIComponent(query)}`);
check(music.found === true && music.track?.watchUrl, 'music search finds a downloadable match');

const render = await request('/api/render', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ q: query, fps: 10, quality: '128', theme, startSec, endSec }),
});
check(render.jobId && render.status === 'queued', 'render request returns a queued job');
check(render.startSec === startSec && render.endSec === endSec, 'render response preserves custom trim bounds');
check(render.theme === theme, 'render response preserves selected theme');

let job;
for (let attempt = 1; attempt <= 90; attempt += 1) {
  await new Promise((resolve) => setTimeout(resolve, 2000));
  job = await request(`/api/jobs/${encodeURIComponent(render.jobId)}`);
  console.log(`      job ${attempt}: ${job.status}`);
  if (job.status === 'done' || job.status === 'failed') break;
}
check(job?.status === 'done', `background render completes${job?.error ? ` (${job.error})` : ''}`);
check(job.meta?.startSec === startSec && job.meta?.endSec === endSec, 'completed job metadata records the trim bounds');
check(job.meta?.theme === theme, 'completed job metadata records the selected theme');

const videoResponse = await fetch(`${baseUrl}/api/jobs/${encodeURIComponent(render.jobId)}/video`);
check(videoResponse.ok, 'video endpoint returns HTTP 200 after completion');
const videoBytes = Buffer.from(await videoResponse.arrayBuffer());
check(videoBytes.length > 1000, 'downloaded MP4 is non-empty');
await fs.writeFile(output, videoBytes);

const { stdout } = await execFileAsync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_name,codec_type', '-of', 'json', output]);
const media = JSON.parse(stdout);
const duration = Number(media.format?.duration || 0);
check(Math.abs(duration - (endSec - startSec)) < 0.25, `MP4 duration is ${duration.toFixed(3)}s (expected ${(endSec - startSec).toFixed(3)}s)`);
check(media.streams?.some((stream) => stream.codec_type === 'video'), 'MP4 contains a video stream');
check(media.streams?.some((stream) => stream.codec_type === 'audio'), 'MP4 contains an audio stream');
console.log(`PASS  downloaded ${videoBytes.length} bytes to ${output}`);
console.log('INTEGRATION TEST PASSED');
