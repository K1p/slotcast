// slotcast login / init: вход через браузер с возвратом в терминал (как gh auth login).
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import readline from "node:readline/promises";
import { accessToken, creatorInfo, loadCreds, saveCreds, SERVER } from "./client.js";
import { CONFIG_NAME, loadConfig } from "./config.js";

function openBrowser(url) {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  execFile(cmd, args, () => {});
}

const done = (title, text) => `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${title}</title>
<link rel="stylesheet" href="${SERVER}/style.css"></head><body><main><h1>${title}</h1><p>${text}</p></main></body></html>`;

// Ждём POST /cb с ключом. Возвращает ключ или бросает ошибку по таймауту.
function catchKey(timeoutMs = 5 * 60e3) {
  const ln = crypto.randomBytes(18).toString("base64url");
  let server;
  const result = new Promise((resolve, reject) => {
    server = http.createServer((req, res) => {
      if (req.method !== "POST" || req.url !== "/cb") {
        res.writeHead(404).end();
        return;
      }
      let body = "";
      req.on("data", (c) => (body += c).length > 1e5 && req.destroy());
      req.on("end", () => {
        const f = new URLSearchParams(body);
        if (f.get("ln") !== ln || !f.get("key")?.startsWith("sc1_")) {
          res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" }).end(done("Not connected", "This login link is stale. Run slotcast login again."));
          return;
        }
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(done("Connected ✓", "You can close this tab and return to your terminal."));
        resolve(f.get("key"));
      });
    });
    server.listen(0, "127.0.0.1");
    setTimeout(() => reject(new Error("вход не завершён за 5 минут")), timeoutMs).unref();
  });
  const ready = new Promise((r) => server.on("listening", r)).then(() => ({
    url: `${SERVER}/api/auth/login?` + new URLSearchParams({ cb: `http://127.0.0.1:${server.address().port}/cb`, ln }),
  }));
  return { ready, result: result.finally(() => server.close()) };
}

// Вписать алиас в [accounts] slotcast.toml, если его там нет.
function ensureAccount(file, alias, handle) {
  let s = fs.readFileSync(file, "utf8");
  const sec = /^\[accounts\][^\n]*\n/m.exec(s);
  const line = `${alias} = "${handle}"\n`;
  const re = new RegExp(`^${alias}\\s*=.*$`, "m");
  if (sec) {
    const start = sec.index + sec[0].length;
    const next = s.slice(start).search(/^\[/m);
    const end = next < 0 ? s.length : start + next;
    const body = s.slice(start, end);
    s = s.slice(0, start) + (re.test(body) ? body.replace(re, line.trim()) : line + body) + s.slice(end);
  } else s += `\n[accounts]\n${line}`;
  fs.writeFileSync(file, s);
}

export async function login(config, alias) {
  if (!alias || !/^[a-z][\w-]*$/i.test(alias)) {
    console.error("slotcast login <алиас>   — например: slotcast login main");
    return 2;
  }
  const { ready, result } = catchKey();
  const { url } = await ready;
  console.log(`Открываю браузер для входа в TikTok («${alias}»)…\nЕсли не открылся: ${url}`);
  openBrowser(url);
  const key = await result;
  const creds = loadCreds(config);
  creds[alias] = { key };
  saveCreds(config, creds);
  const ci = await creatorInfo(await accessToken(config, alias));
  ensureAccount(config.file, alias, `@${ci.creator_username}`);
  console.log(`✓ ${alias}: ${ci.creator_nickname} (@${ci.creator_username}) подключён · видимость: ${ci.privacy_level_options.join(", ")}`);
  return 0;
}

const TEMPLATE = (tz) => `# Slotcast — публикация в TikTok по расписанию. Документация: ${SERVER}
timezone = "${tz}"
min_gap_hours = 20          # не чаще одного ролика в сутки на аккаунт
lead_minutes = 10           # не раньше чем через N минут после schedule

[accounts]                  # заполняется командой slotcast login <алиас>

[slots]                     # время по умолчанию, если в посте нет at, например:
# main = "18:00"

[defaults]
privacy = "PUBLIC_TO_EVERYONE"
comments = true
duet = false
stitch = false
ai_generated = false
branded = false
`;

export async function init(dir, alias) {
  const file = path.join(dir, CONFIG_NAME);
  if (fs.existsSync(file)) console.log(`slotcast.toml уже есть: ${file}`);
  else {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    fs.writeFileSync(file, TEMPLATE(tz));
    fs.mkdirSync(path.join(dir, "posts"), { recursive: true });
    console.log(`✓ создан slotcast.toml (пояс ${tz}) и папка posts/`);
  }
  const gi = path.join(dir, ".gitignore");
  if (fs.existsSync(path.join(dir, ".git")) || fs.existsSync(gi)) {
    const cur = fs.existsSync(gi) ? fs.readFileSync(gi, "utf8") : "";
    if (!/^\.slotcast\/?$/m.test(cur)) fs.appendFileSync(gi, `${cur && !cur.endsWith("\n") ? "\n" : ""}.slotcast/\n`);
  }
  if (!alias && process.stdin.isTTY) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    alias = (await rl.question("Подключить TikTok-аккаунт сейчас? Алиас (например main) или Enter — позже: ")).trim();
    rl.close();
  }
  if (!alias) {
    console.log("Подключить позже: slotcast login <алиас>");
    return 0;
  }
  return login(loadConfig(file), alias);
}

// Скилл для Claude Code и Codex: копия skill/slotcast/SKILL.md в их папки скиллов.
export function installSkill(sub) {
  if (sub !== "install") {
    console.error("slotcast skill install");
    return 2;
  }
  const src = new URL("../skill/slotcast/SKILL.md", import.meta.url).pathname;
  const home = process.env.HOME ?? "";
  let n = 0;
  for (const base of [".claude", ".codex"]) {
    if (!fs.existsSync(path.join(home, base))) continue;
    const dir = path.join(home, base, "skills", "slotcast");
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(src, path.join(dir, "SKILL.md"));
    console.log(`✓ ${path.join("~", base, "skills", "slotcast", "SKILL.md")}`);
    n++;
  }
  if (!n) console.log("Не нашёл ~/.claude и ~/.codex. Скопируй skill/slotcast/SKILL.md в папку скиллов своего агента.");
  return 0;
}
