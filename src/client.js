// Локальное состояние проекта (.slotcast/) и вызовы TikTok Content Posting API с машины пользователя.
import fs from "node:fs";
import path from "node:path";

export const SERVER = process.env.SLOTCAST_SERVER ?? "https://slotcast-kappa.vercel.app";
const API = "https://open.tiktokapis.com/v2";

function stateDir(config) {
  const d = path.join(config.root, ".slotcast");
  fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  return d;
}
function readJson(file, dflt) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return dflt;
  }
}
function writeJson(file, data) {
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export const credFile = (c) => path.join(stateDir(c), "credentials.json");
export const queueFile = (c) => path.join(stateDir(c), "queue.json");
export const historyFile = (c) => path.join(stateDir(c), "history.json");

export const loadCreds = (c) => readJson(credFile(c), {});
export const saveCreds = (c, d) => writeJson(credFile(c), d);
export const loadQueue = (c) => readJson(queueFile(c), []);
export const saveQueue = (c, q) => writeJson(queueFile(c), q);
export const loadHistory = (c) => readJson(historyFile(c), []);
export const saveHistory = (c, h) => writeJson(historyFile(c), h);

const tokenCache = new Map();

// Ключ подключения → access token через сервер Slotcast. Обновлённый ключ сохраняем.
export async function accessToken(config, alias) {
  if (tokenCache.has(alias)) return tokenCache.get(alias);
  const creds = loadCreds(config);
  const cur = creds[alias];
  if (!cur) throw new Error(`аккаунт «${alias}» не подключён: slotcast connect ${alias} <ключ>`);
  const r = await fetch(`${SERVER}/api/token`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: cur.key }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`сервер Slotcast: ${j.error ?? r.status}`);
  if (j.key !== cur.key || j.name !== cur.name) {
    creds[alias] = { ...cur, key: j.key, name: j.name, open_id: j.open_id };
    saveCreds(config, creds);
  }
  tokenCache.set(alias, j.access_token);
  return j.access_token;
}

async function tt(token, endpoint, body) {
  const r = await fetch(`${API}${endpoint}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=UTF-8" },
    body: JSON.stringify(body ?? {}),
  });
  const j = await r.json().catch(() => ({}));
  if (j.error?.code && j.error.code !== "ok") {
    const e = new Error(`TikTok ${endpoint}: ${j.error.code} — ${j.error.message}`);
    e.code = j.error.code;
    throw e;
  }
  return j.data;
}

export const creatorInfo = (token) => tt(token, "/post/publish/creator_info/query/");

// TikTok: файл до 64 МБ — одним куском; больше — куски по 10 МБ, последний забирает остаток (до 128 МБ).
export function planChunks(size) {
  const MB = 1024 * 1024;
  if (size <= 64 * MB) return { chunk: size, count: 1 };
  const chunk = 10 * MB;
  return { chunk, count: Math.floor(size / chunk) };
}

// Загрузка файлом: init → PUT кусками → publish_id.
export async function publishFile(token, { file, caption, opts, coverAt }) {
  const size = fs.statSync(file).size;
  const { chunk, count } = planChunks(size);
  const postInfo = {
    title: caption,
    privacy_level: opts.privacy,
    disable_comment: !opts.comments,
    disable_duet: !opts.duet,
    disable_stitch: !opts.stitch,
    brand_content_toggle: !!opts.branded,
    brand_organic_toggle: !!opts.brand_organic,
    is_aigc: !!opts.ai_generated,
  };
  if (coverAt != null) postInfo.video_cover_timestamp_ms = Math.round(coverAt * 1000);
  const init = await tt(token, "/post/publish/video/init/", {
    post_info: postInfo,
    source_info: { source: "FILE_UPLOAD", video_size: size, chunk_size: chunk, total_chunk_count: count },
  });
  const fd = fs.openSync(file, "r");
  try {
    for (let i = 0; i < count; i++) {
      const start = i * chunk;
      const end = i === count - 1 ? size - 1 : start + chunk - 1; // последний кусок забирает остаток
      const buf = Buffer.alloc(end - start + 1);
      fs.readSync(fd, buf, 0, buf.length, start);
      const r = await fetch(init.upload_url, {
        method: "PUT",
        headers: { "Content-Type": "video/mp4", "Content-Length": String(buf.length), "Content-Range": `bytes ${start}-${end}/${size}` },
        body: buf,
      });
      if (r.status !== 201 && r.status !== 206) throw new Error(`загрузка куска ${i + 1}/${count}: HTTP ${r.status}`);
    }
  } finally {
    fs.closeSync(fd);
  }
  return init.publish_id;
}

export const publishStatus = (token, id) => tt(token, "/post/publish/status/fetch/", { publish_id: id });
