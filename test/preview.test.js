import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { loadQueue } from "../src/client.js";
import { loadConfig } from "../src/config.js";
import { readPost } from "../src/posts.js";
import { pendingPosts, startPreview } from "../src/preview.js";
import { formatLocal } from "../src/time.js";

const CREATOR = {
  creator_nickname: "Main", creator_username: "main", privacy_level_options: ["PUBLIC_TO_EVERYONE", "SELF_ONLY"],
  comment_disabled: false, duet_disabled: true, stitch_disabled: false, max_video_post_duration_sec: 600,
};
const day = (n) => formatLocal(new Date(Date.now() + n * 86400e3), "UTC");

async function setup(t, creators = { main: CREATOR }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "slotcast-"));
  fs.mkdirSync(path.join(dir, "posts"));
  fs.writeFileSync(path.join(dir, "slotcast.toml"), `timezone = "UTC"\n[accounts]\nmain = "@main"\n`);
  const files = ["red", "blue"].map((c, i) => {
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `color=c=${c}:s=720x1280:d=4:r=30`, "-c:v", "libx264", "-pix_fmt", "yuv420p", path.join(dir, `${c}.mp4`)]);
    const f = path.join(dir, "posts", `${c}.md`);
    fs.writeFileSync(f, `---\naccount: main # keep\nvideo: ../${c}.mp4\nat: "${day(i + 2)}"\nprivacy: PUBLIC_TO_EVERYONE\ncomments: true\n---\nCaption ${c}\n`);
    return f;
  });
  const config = loadConfig(path.join(dir, "slotcast.toml"));
  const p = await startPreview(config, files, { online: async () => creators });
  t.after(p.close);
  const u = new URL(p.url);
  const call = async (method, route, body, headers = { Origin: u.origin }) => {
    const r = await fetch(`${u.origin}${route}${u.search}`, { method, headers, body: body && JSON.stringify(body) });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  const state = async () => (await call("GET", "/api/state")).data;
  const values = async () => Object.fromEntries((await state()).posts.map((x) => [x.id, x.values]));
  return { config, files, p, u, call, state, values };
}

test("настройки из файла не подставляются: их выбирает человек", async (t) => {
  const { state } = await setup(t);
  const s = await state();
  const v = s.posts[0].values;
  assert.equal(v.caption, "Caption red");
  assert.deepEqual([v.privacy, v.comments, v.duet, v.stitch, v.disclose], ["", false, false, false, false]);
  assert.ok(s.issues.red.some((i) => i.field === "privacy" && i.level === "error"));
  assert.equal(s.posts[0].creator.duet, false);
});

test("без выбора приватности в очередь не ставит; после выбора сохраняет файл и ставит", async (t) => {
  const { config, files, call, values } = await setup(t);
  const v = await values();
  assert.equal((await call("POST", "/api/schedule", { posts: v })).status, 422);
  assert.equal(loadQueue(config).length, 0);
  Object.assign(v.red, { privacy: "SELF_ONLY", caption: "Edited: #tag" });
  v.blue.include = false;
  assert.equal((await call("POST", "/api/schedule", { posts: v })).status, 200);
  const q = loadQueue(config);
  assert.equal(q.length, 1);
  assert.equal(q[0].caption, "Edited: #tag");
  assert.equal(q[0].opts.privacy, "SELF_ONLY");
  assert.equal(q[0].opts.comments, false);
  const saved = readPost(files[0], config);
  assert.deepEqual(saved.errors, []);
  assert.deepEqual([saved.caption, saved.opts.privacy, saved.opts.comments, saved.at], ["Edited: #tag", "SELF_ONLY", false, v.red.at]);
  assert.match(fs.readFileSync(files[0], "utf8"), /# keep/);
  assert.equal(readPost(files[1], config).opts.privacy, "PUBLIC_TO_EVERYONE");
  assert.equal((await call("POST", "/api/schedule", { posts: v })).status, 409);
  assert.deepEqual(pendingPosts(config).files, [files[1]]);
});

test("раскрытие рекламы: нужен выбор, branded не бывает приватным", async (t) => {
  const { call, values } = await setup(t);
  const v = await values();
  Object.assign(v.red, { privacy: "SELF_ONLY", disclose: true });
  let r = await call("POST", "/api/check", { posts: v });
  assert.ok(r.data.issues.red.some((i) => i.field === "disclosure"));
  v.red.branded = true;
  r = await call("POST", "/api/check", { posts: v });
  assert.ok(r.data.issues.red.some((i) => i.field === "privacy" && i.text.includes("branded")));
});

test("файл изменили снаружи: не затираем, после перезагрузки видна новая версия", async (t) => {
  const { files, call, values } = await setup(t);
  const v = await values();
  fs.writeFileSync(files[0], fs.readFileSync(files[0], "utf8").replace("Caption red", "From agent"));
  fs.utimesSync(files[0], new Date(), new Date(Date.now() + 5000));
  assert.equal((await call("POST", "/api/save", { posts: v })).status, 409);
  assert.match(fs.readFileSync(files[0], "utf8"), /From agent/);
  assert.equal((await values()).red.caption, "From agent");
});

test("аккаунт недоступен — ошибка у поста; чужие запросы отклоняются", async (t) => {
  const { u, call, state } = await setup(t, { main: { unavailable: "try again later" } });
  assert.ok((await state()).issues.red.some((i) => i.field === "account" && i.text === "try again later"));
  assert.equal((await fetch(`${u.origin}/api/state`)).status, 403);
  assert.equal((await call("POST", "/api/check", {}, { Origin: "https://evil.example" })).status, 403);
});

test("видео отдаётся по частям", async (t) => {
  const { u } = await setup(t);
  const r = await fetch(`${u.origin}/video${u.search}&id=red`, { headers: { Range: "bytes=0-99" } });
  assert.equal(r.status, 206);
  assert.equal((await r.arrayBuffer()).byteLength, 100);
});
