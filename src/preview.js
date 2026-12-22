// slotcast preview: локальная страница, где человек проверяет посты, выбирает настройки и подтверждает расписание.
// Требования TikTok к такой странице: https://developers.tiktok.com/doc/content-sharing-guidelines
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { checkPosts, LIMITS } from "./check.js";
import { loadQueue } from "./client.js";
import { agentRunning, enqueue, onlineContext, queueContext } from "./commands.js";
import { openBrowser } from "./login.js";
import { listPosts, readPost, savePost } from "./posts.js";
import { formatLocal, parseLocal } from "./time.js";

const PAGE = new URL("./preview.html", import.meta.url);
const MIME = { ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm" };

// Без аргументов показываем то, что ещё предстоит выложить.
export function pendingPosts(config, now = new Date()) {
  const busy = new Set(loadQueue(config).filter((x) => ["scheduled", "publishing", "published"].includes(x.status)).map((x) => x.id));
  const files = [];
  const skipped = { queued: 0, past: 0 };
  for (const f of listPosts(config.postsDir)) {
    const p = readPost(f, config);
    const t = p.at ? parseLocal(p.at, config.timezone) : null;
    if (busy.has(p.id)) skipped.queued++;
    else if (t && t < now) skipped.past++;
    else files.push(f);
  }
  return { files, skipped };
}

function sendVideo(req, res, file) {
  const size = fs.statSync(file).size;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
  let start = 0, end = size - 1;
  if (m && (m[1] || m[2])) {
    start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    if (m[1] && m[2]) end = Math.min(end, Number(m[2]));
    if (start > end) return res.writeHead(416, { "Content-Range": `bytes */${size}` }).end();
  }
  res.writeHead(m ? 206 : 200, {
    "Content-Type": MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream",
    "Content-Length": end - start + 1, "Accept-Ranges": "bytes",
    ...(m && { "Content-Range": `bytes ${start}-${end}/${size}` }),
  });
  const s = fs.createReadStream(file, { start, end });
  s.on("error", () => res.destroy());
  res.on("close", () => s.destroy());
  s.pipe(res);
}

async function readBody(req) {
  let s = "";
  for await (const c of req) {
    s += c;
    if (s.length > 5e6) throw new Error("request is too large");
  }
  return JSON.parse(s || "{}");
}

/** Сервер страницы. online(aliases) → creator_info по аккаунтам (в тестах подменяется). */
export async function startPreview(config, files, { online, agentOk = true } = {}) {
  const token = crypto.randomBytes(18).toString("base64url");
  let base = [];
  let byId = new Map();
  const mtimes = new Map();
  let creators = {};
  let edits = {}; // последние правки: перезагрузка страницы их не теряет
  let scheduled = null;
  let closeTimer = null;
  let finish;
  const finished = new Promise((r) => (finish = r));

  // Настройки намеренно пустые: TikTok требует, чтобы их выбрал человек.
  const initial = (r) => ({
    include: true, caption: r.caption, at: r.atLocal ?? "", coverAt: typeof r.coverAt === "number" ? r.coverAt : null,
    privacy: "", comments: false, duet: false, stitch: false,
    disclose: false, branded: false, brand_organic: false, ai_generated: r.opts.ai_generated === true,
  });

  // Файл поменяли снаружи (например, агент исправил подпись) — берём его версию вместо правок страницы.
  function reload() {
    base = checkPosts(config, files, { queue: queueContext(config, files.map((f) => path.basename(f, ".md"))) }).results;
    byId = new Map(base.map((r) => [r.id, r]));
    for (const r of base) {
      const t = fs.statSync(r.file).mtimeMs;
      if (mtimes.get(r.id) !== t) delete edits[r.id];
      mtimes.set(r.id, t);
    }
  }
  function save(results) {
    const changed = results.filter((r) => fs.statSync(r.file).mtimeMs !== mtimes.get(r.id));
    if (changed.length) throw Object.assign(new Error(`changed on disk since you opened the page: ${changed.map((r) => `${r.id}.md`).join(", ")}. Reload the page to see the new version.`), { status: 409 });
    for (const r of results) {
      savePost(r.file, edits[r.id]);
      mtimes.set(r.id, fs.statSync(r.file).mtimeMs);
    }
  }

  function check(input) {
    edits = Object.fromEntries(base.map((r) => [r.id, { ...initial(r), ...edits[r.id], ...input?.[r.id] }]));
    const use = base.filter((r) => edits[r.id].include);
    return checkPosts(config, use.map((r) => r.file), {
      edits, creators, queue: queueContext(config, use.map((r) => r.id)),
    });
  }
  const issues = (rep) => Object.fromEntries(rep.results.map((r) => [r.id, r.issues]));

  async function state() {
    reload();
    creators = (await online([...new Set(base.map((r) => r.account).filter(Boolean))])) ?? {};
    const rep = check();
    return {
      timezone: config.timezone, captionMax: LIMITS.captionMax, agentOk, scheduled: !!scheduled, issues: issues(rep),
      posts: base.map((r) => {
        const ci = creators[r.account];
        return {
          id: r.id, account: r.account, handle: r.handle, file: r.video && path.basename(r.video), probe: r.probe,
          hasVideo: !!r.video && fs.existsSync(r.video), values: edits[r.id],
          fileBranded: !!(r.opts.branded || r.opts.brand_organic),
          creator: ci && !ci.unavailable ? {
            nickname: ci.creator_nickname, username: ci.creator_username, avatar: ci.creator_avatar_url,
            privacy: ci.privacy_level_options, comments: !ci.comment_disabled, duet: !ci.duet_disabled, stitch: !ci.stitch_disabled,
          } : null,
        };
      }),
    };
  }

  const queueView = () => {
    const ids = scheduled ?? [];
    return loadQueue(config).filter((x) => ids.includes(x.id) && x.added >= startedAt).map((x) => ({
      id: x.id, account: x.account, status: x.status, error: x.error, url: x.url, at: formatLocal(new Date(x.at), config.timezone),
    })).sort((a, b) => a.at.localeCompare(b.at));
  };
  const startedAt = new Date().toISOString();

  const server = http.createServer(async (req, res) => {
    const json = (code, data) => res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(data));
    try {
      const origin = `http://127.0.0.1:${server.address().port}`;
      const url = new URL(req.url, origin);
      // Только эта страница: чужой сайт в браузере не должен ни читать, ни ставить посты.
      if (`http://${req.headers.host}` !== origin || url.searchParams.get("t") !== token) return res.writeHead(403).end("Open the link printed by slotcast preview.");
      if (req.method === "POST" && req.headers.origin !== origin) return res.writeHead(403).end();
      const route = `${req.method} ${url.pathname}`;
      if (route !== "POST /api/leave") clearTimeout(closeTimer);

      if (route === "GET /") {
        const nonce = crypto.randomBytes(16).toString("base64");
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
          "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src https:; media-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
        }).end(fs.readFileSync(PAGE, "utf8").replaceAll("__NONCE__", nonce));
      } else if (route === "GET /api/state") json(200, await state());
      else if (route === "GET /video") {
        const r = byId.get(url.searchParams.get("id"));
        if (!r?.video || !fs.existsSync(r.video)) return res.writeHead(404).end();
        sendVideo(req, res, r.video);
      } else if (route === "POST /api/check") json(200, { issues: issues(check((await readBody(req)).posts)) });
      else if (route === "POST /api/save") {
        const rep = check((await readBody(req)).posts);
        save(base);
        json(200, { ok: true, issues: issues(rep) });
      } else if (route === "POST /api/schedule") {
        const input = (await readBody(req)).posts;
        if (scheduled) return json(409, { error: "these posts are already scheduled" });
        const rep = check(input);
        if (!rep.ok || !rep.results.length) return json(422, { issues: issues(rep) });
        save(rep.results);
        enqueue(config, rep.results);
        scheduled = rep.results.map((r) => r.id);
        console.log(`✓ Scheduled: ${scheduled.length}`);
        for (const r of rep.results) console.log(`  ${r.atLocal}  ${r.account}  ${r.id}  ${r.opts.privacy}`);
        json(200, { ok: true });
      } else if (route === "GET /api/queue") json(200, { queue: queueView() });
      else if (route === "POST /api/leave") {
        // вкладку закрыли или перезагрузили: после перезагрузки сразу придёт новый запрос
        closeTimer = setTimeout(() => finish(scheduled), 4000);
        res.writeHead(204).end();
      } else if (route === "POST /api/done") {
        json(200, { ok: true });
        finish(scheduled);
      } else res.writeHead(404).end();
    } catch (e) {
      if (!res.headersSent) json(e.status ?? 500, { error: e.message });
      else res.destroy();
    }
  });
  reload();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    url: `http://127.0.0.1:${server.address().port}/?t=${token}`,
    finished,
    close: () => {
      clearTimeout(closeTimer);
      server.close();
      server.closeAllConnections();
    },
  };
}

export async function preview(config, files, { open }) {
  if (!files.length) {
    const p = pendingPosts(config);
    files = p.files;
    if (p.skipped.queued) console.log(`Skipped: ${p.skipped.queued} already queued or published.`);
    if (p.skipped.past) console.log(`Skipped: ${p.skipped.past} with a time in the past (name the file to reschedule it).`);
  }
  if (!files.length) {
    console.error("Nothing to review.");
    return 2;
  }
  for (const f of files) if (!fs.existsSync(f)) throw new Error(`file not found: ${f}`);
  const agentOk = process.platform !== "darwin" || agentRunning(config);
  const p = await startPreview(config, files, { agentOk, online: (aliases) => onlineContext(config, aliases, { soft: true }) });
  console.log(`Review ${files.length} post(s) in the browser: ${p.url}`);
  console.log("Nothing is scheduled until you press Schedule there. Ctrl+C to quit.");
  if (open) openBrowser(p.url);
  const done = await p.finished;
  p.close();
  if (!done) {
    console.log("Page closed, nothing was scheduled.");
    return 1;
  }
  if (!agentOk) console.log("! The background agent is not running: slotcast agent install");
  return 0;
}
