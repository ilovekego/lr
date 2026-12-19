import { spawn } from "node:child_process";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

// Consume frames with backpressure and collect the actual FFmpeg failure.
// Observe both child-process and stdin errors immediately, even if spawn fails.
export async function runFfmpeg(args, frames, { executable = "ffmpeg" } = {}) {
  const child = spawn(executable, args, { stdio: ["pipe", "ignore", "pipe"] });
  let stderr = "";
  let spawnError;
  child.stderr.on("data", chunk => {
    stderr = (stderr + chunk.toString()).slice(-16384);
  });
  const closed = new Promise(resolve => {
    child.once("error", error => { spawnError = error; });
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
  const input = pipeline(Readable.from(frames, { objectMode: false, highWaterMark: 1 }), child.stdin)
    .then(() => null, error => {
      // FFmpeg can close stdin before the last frame when -shortest is used.
      if (!["EPIPE", "ERR_STREAM_PREMATURE_CLOSE"].includes(error.code)) child.kill("SIGTERM");
      return error;
    });
  const [exit, inputError] = await Promise.all([closed, input]);
  if (spawnError) throw new Error(`Unable to start FFmpeg: ${spawnError.message}`, { cause: spawnError });
  if (exit.code !== 0) {
    throw new Error(`FFmpeg exited (${exit.signal || exit.code}): ${stderr.trim().slice(-4000) || "No diagnostic output"}`);
  }
  if (inputError && !["EPIPE", "ERR_STREAM_PREMATURE_CLOSE"].includes(inputError.code)) throw inputError;
}
