import test from 'node:test';
import assert from 'node:assert/strict';
import { runFfmpeg } from '../ffmpegRunner.js';

function* frames() { for (let i=0;i<8;i++) yield Buffer.alloc(1024*1024); }

test('pipe failure preserves encoder stderr instead of crashing Node', async () => {
 await assert.rejects(runFfmpeg(['-e','process.stderr.write("synthetic encoder failure"); process.exit(7)'],frames(),{executable:process.execPath}), /FFmpeg exited \(7\): synthetic encoder failure/);
});
test('missing executable rejects safely', async () => {
 await assert.rejects(runFfmpeg([],frames(),{executable:'/nonexistent-ffmpeg-test-binary'}), /Unable to start FFmpeg/);
});
test('successful encoder consumes frames', async () => {
 await runFfmpeg(['-e','process.stdin.resume()'],frames(),{executable:process.execPath});
});
test('frame generation exception rejects safely', async () => {
 function* bad(){yield Buffer.alloc(128); throw new Error('bad frame');}
 await assert.rejects(runFfmpeg(['-e','process.stdin.resume()'],bad(),{executable:process.execPath}), /bad frame|FFmpeg exited/);
});
