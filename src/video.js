// Свойства видео через ffprobe и хэш файла.
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";

let ffprobeOk;
export function hasFfprobe() {
  if (ffprobeOk === undefined) {
    try {
      execFileSync("ffprobe", ["-version"], { stdio: "ignore" });
      ffprobeOk = true;
    } catch {
      ffprobeOk = false;
    }
  }
  return ffprobeOk;
}

export function probe(file) {
  const out = execFileSync("ffprobe", [
    "-v", "error", "-show_entries",
    "format=duration,format_name:stream=codec_type,codec_name,width,height,avg_frame_rate:stream_tags=rotate",
    "-of", "json", file,
  ], { encoding: "utf8" });
  const j = JSON.parse(out);
  const v = j.streams.find((s) => s.codec_type === "video");
  const a = j.streams.find((s) => s.codec_type === "audio");
  const [n, d] = (v?.avg_frame_rate ?? "0/1").split("/").map(Number);
  let w = v?.width, h = v?.height;
  if (Math.abs(Number(v?.tags?.rotate ?? 0)) % 180 === 90) [w, h] = [h, w];
  return {
    duration: Number(j.format.duration),
    container: j.format.format_name,
    vcodec: v?.codec_name ?? null,
    acodec: a?.codec_name ?? null,
    width: w, height: h,
    fps: d ? n / d : 0,
  };
}

export function sha256(file) {
  const h = crypto.createHash("sha256");
  const fd = fs.openSync(file, "r");
  const buf = Buffer.alloc(1 << 20);
  let n;
  while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
  fs.closeSync(fd);
  return h.digest("hex");
}
