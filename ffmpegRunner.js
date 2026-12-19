import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

// APT buildpacks unpack packages rather than registering their private library
// directories with ldconfig. Include nested directories such as pulse, BLAS and LAPACK.
export function aptLibraryEnvironment(aptRoot, base = process.env) {
  const dirs = new Set();
  function scan(dir) {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); }
    catch (error) {
      if (["ENOENT", "ENOTDIR"].includes(error.code)) return;
      throw error;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) scan(path.join(dir, entry.name));
      else if ((entry.isFile() || entry.isSymbolicLink()) && /\.so(?:\.|$)/.test(entry.name)) dirs.add(dir);
    }
  }
  scan(path.join(aptRoot, "usr/lib"));
  scan(path.join(aptRoot, "lib"));
  const paths = [...new Set([...Array.from(dirs).sort(), ...(base.LD_LIBRARY_PATH || "").split(":").filter(Boolean)])];
  return paths.length ? { ...base, LD_LIBRARY_PATH: paths.join(":") } : { ...base };
}

// Consume frames with backpressure and collect the actual FFmpeg failure.
// Observe both child-process and stdin errors immediately, even if spawn fails.
export async function runFfmpeg(args, frames, { executable = "ffmpeg" } = {}) {
  const aptRoot = "/app/.apt";
  const packagedFfmpeg = path.join(aptRoot, "usr/bin/ffmpeg");
  const usePackaged = executable === "ffmpeg" && existsSync(packagedFfmpeg);
  const env = usePackaged ? aptLibraryEnvironment(aptRoot) : process.env;
  const child = spawn(usePackaged ? packagedFfmpeg : executable, args, { env, stdio: ["pipe", "ignore", "pipe"] });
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
