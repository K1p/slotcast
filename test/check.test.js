import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkPosts } from "../src/check.js";
import { loadConfig } from "../src/config.js";
import { parseLocal } from "../src/time.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "slotcast-"));
fs.writeFileSync(path.join(dir, "slotcast.toml"), `timezone = "Asia/Dubai"\n[accounts]\nru = "@ru"\n[slots]\nru = "18:00"\n`);
fs.mkdirSync(path.join(dir, "posts"));
const vid = path.join(dir, "v.mp4");
execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=red:s=540x960:d=4:r=30", "-f", "lavfi", "-i", "anullsrc", "-t", "4", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", vid]);
const now = parseLocal("2026-12-20 10:00", "Asia/Dubai");
const config = loadConfig(path.join(dir, "slotcast.toml"));

function post(name, front, caption = "Хук\n\nТекст #тег") {
  const p = path.join(dir, "posts", `${name}.md`);
  fs.writeFileSync(p, `---\n${front}\n---\n${caption}\n`);
  return p;
}
const run = (...files) => checkPosts(config, files, { now }).results;

test("чистый пост получает ближайший слот", () => {
  const [r] = run(post("ok", "account: ru\nvideo: ../v.mp4"));
  assert.deepEqual(r.errors, []);
  assert.equal(r.atLocal, "2026-12-20 18:00");
  assert.ok(r.warnings.some((w) => w.includes("below 720p")));
});

test("второй пост в тот же аккаунт уходит на следующий день, явное время рядом — ошибка", () => {
  const [a, b, c] = run(post("a", "account: ru\nvideo: ../v.mp4"), post("b", "account: ru\nvideo: ../v.mp4"),
    post("c", 'account: ru\nvideo: ../v.mp4\nat: "2026-12-20 20:00"'));
  assert.equal(a.atLocal, "2026-12-20 18:00");
  assert.equal(b.atLocal, "2026-12-21 18:00");
  assert.ok(c.errors.some((e) => e.includes("less than 20 h")));
  assert.ok(b.errors.some((e) => e.includes("the same file")));
});

test("ошибки: аккаунт, файл, время в прошлом, подпись, privacy", () => {
  const [r] = run(post("bad", 'account: en\nvideo: ../nope.mp4\nat: "2026-12-19 18:00"\nprivacy: ALL', "x".repeat(2201)));
  const all = r.errors.join(" | ");
  for (const s of ["account \"en\"", "file not found", "privacy \"ALL\"", "2201 characters"]) assert.ok(all.includes(s), s);
});

test("ограничения аккаунта из creator_info", () => {
  const p = post("ci", "account: ru\nvideo: ../v.mp4\nduet: true");
  const [r] = checkPosts(config, [p], { now, creators: { ru: {
    privacy_level_options: ["SELF_ONLY"], comment_disabled: false, duet_disabled: true, stitch_disabled: false,
    max_video_post_duration_sec: 3,
  } } }).results;
  const all = r.errors.join(" | ");
  for (const s of ["PUBLIC_TO_EVERYONE", "duets", "allows 3 s"]) assert.ok(all.includes(s), s);
});

test("время в поясе проекта", () => {
  assert.equal(parseLocal("2026-12-20 18:00", "Asia/Dubai").toISOString(), "2026-12-20T14:00:00.000Z");
  assert.equal(parseLocal("2026-07-01 12:00", "Europe/Berlin").toISOString(), "2026-07-01T10:00:00.000Z");
});
