// Команды очереди, публикации и агента.
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline/promises";
import { checkPosts } from "./check.js";
import {
  accessToken, creatorInfo, loadCreds, loadHistory, loadQueue, publishFile, publishStatus,
  saveCreds, saveHistory, saveQueue, SERVER,
} from "./client.js";
import { formatLocal } from "./time.js";
import { sha256 } from "./video.js";

const MISSED_AFTER_MS = 2 * 3600e3; // компьютер спал дольше — не публикуем с опозданием, ждём решения

export function connect(config, alias, key) {
  key = key?.trim();
  if (!alias || !key?.startsWith("sc1_")) {
    console.error(`slotcast connect <алиас> <ключ>\nКлюч выдаётся после входа: ${SERVER}/api/auth/login`);
    return 2;
  }
  if (!(alias in config.accounts)) console.log(`! алиаса «${alias}» нет в [accounts] slotcast.toml — добавь его`);
  const creds = loadCreds(config);
  creds[alias] = { key };
  saveCreds(config, creds);
  console.log(`✓ ключ сохранён для «${alias}». Проверка: slotcast accounts`);
  return 0;
}

export async function accounts(config) {
  const creds = loadCreds(config);
  let bad = 0;
  for (const alias of Object.keys(config.accounts)) {
    if (!creds[alias]) {
      console.log(`✗ ${alias}: не подключён — ${SERVER}/api/auth/login, затем slotcast connect ${alias} <ключ>`);
      bad++;
      continue;
    }
    try {
      const ci = await creatorInfo(await accessToken(config, alias));
      console.log(`✓ ${alias}: ${ci.creator_nickname} (@${ci.creator_username}) · видимость: ${ci.privacy_level_options.join(", ")} · до ${ci.max_video_post_duration_sec} с`);
      if (ci.comment_disabled || ci.duet_disabled || ci.stitch_disabled) {
        console.log(`    в настройках аккаунта выключены: ${[ci.comment_disabled && "комментарии", ci.duet_disabled && "дуэты", ci.stitch_disabled && "стежки"].filter(Boolean).join(", ")}`);
      }
    } catch (e) {
      console.log(`✗ ${alias}: ${e.message}`);
      bad++;
    }
  }
  return bad ? 1 : 0;
}

// creator_info для аккаунтов, если есть ключи; иначе null (офлайн-проверка).
export async function onlineContext(config, aliases) {
  const creds = loadCreds(config);
  const need = [...new Set(aliases)].filter((a) => creds[a]);
  if (!need.length) return null;
  const creators = {};
  for (const a of need) {
    try {
      creators[a] = await creatorInfo(await accessToken(config, a));
    } catch (e) {
      if (e.code === "spam_risk_too_many_pending_share" || e.code === "reached_active_user_cap") creators[a] = null;
      else throw new Error(`${a}: ${e.message}`);
    }
  }
  return creators;
}

export function queueContext(config, excludeIds = []) {
  return loadQueue(config)
    .filter((q) => (q.status === "scheduled" || q.status === "publishing") && !excludeIds.includes(q.id))
    .map((q) => ({ account: q.account, at: q.at, id: q.id }));
}

export async function schedule(config, files, { yes, printReport }) {
  const probe = checkPosts(config, files, {});
  const ids = probe.results.map((r) => r.id);
  const creators = await onlineContext(config, probe.results.map((r) => r.account).filter(Boolean));
  const rep = checkPosts(config, files, { queue: queueContext(config, ids), creators: creators ?? undefined });
  printReport(config, rep);
  if (!rep.ok) return 1;
  const missing = rep.results.filter((r) => !creators || !creators[r.account]);
  if (missing.length) {
    console.log(`\nНе подключены: ${[...new Set(missing.map((r) => r.account))].join(", ")} — slotcast connect <алиас> <ключ>.`);
    return 1;
  }
  if (!yes) {
    if (!process.stdin.isTTY) {
      console.log("\nПодтверди: повтори команду с --yes (после того как пользователь проверил список выше).");
      return 1;
    }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const ans = (await rl.question(`\nПоставить в очередь ${rep.results.length} публ.? Видео уйдут в TikTok в указанное время. [y/N] `)).trim().toLowerCase();
    rl.close();
    if (ans !== "y" && ans !== "yes" && ans !== "д" && ans !== "да") return 1;
  }
  const q = loadQueue(config).filter((x) => !ids.includes(x.id) || !["scheduled", "failed", "missed", "cancelled"].includes(x.status));
  for (const r of rep.results) {
    q.push({
      id: r.id, account: r.account, at: r.at.toISOString(), video: r.video, sha256: r.sha256,
      caption: r.caption, opts: r.opts, coverAt: r.coverAt ?? null, status: "scheduled", added: new Date().toISOString(),
    });
  }
  saveQueue(config, q);
  console.log(`\n✓ В очереди: ${rep.results.length}. Публикует агент: slotcast agent status`);
  return 0;
}

export function showQueue(config) {
  const q = loadQueue(config).sort((a, b) => a.at.localeCompare(b.at));
  if (!q.length) {
    console.log("Очередь пуста.");
    return 0;
  }
  const icon = { scheduled: "◷", publishing: "↑", published: "✓", failed: "✗", missed: "!", cancelled: "–" };
  for (const x of q) {
    const when = formatLocal(new Date(x.at), config.timezone);
    const extra = x.url ? ` ${x.url}` : x.error ? ` — ${x.error}` : "";
    console.log(`${icon[x.status] ?? "?"} ${when}  ${x.account}  ${x.id}  ${x.status}${extra}`);
  }
  return 0;
}

export function cancel(config, id) {
  const q = loadQueue(config);
  const x = q.find((i) => i.id === id && i.status === "scheduled");
  if (!x) {
    console.error(`«${id}» нет среди запланированных.`);
    return 1;
  }
  x.status = "cancelled";
  saveQueue(config, q);
  console.log(`✓ снято: ${id}`);
  return 0;
}

function lock(config) {
  const p = path.join(config.root, ".slotcast", "run.lock");
  try {
    const fd = fs.openSync(p, "wx");
    fs.writeSync(fd, String(process.pid));
    fs.closeSync(fd);
  } catch {
    const pid = Number(fs.readFileSync(p, "utf8"));
    try {
      process.kill(pid, 0);
      return null; // другой run ещё работает
    } catch {
      fs.writeFileSync(p, String(process.pid));
    }
  }
  return () => fs.rmSync(p, { force: true });
}

function log(config, msg) {
  const line = `${new Date().toISOString()} ${msg}`;
  console.log(line);
  fs.appendFileSync(path.join(config.root, ".slotcast", "agent.log"), line + "\n");
}

// Один проход агента: публикует всё, чьё время подошло.
export async function run(config, { onlyId } = {}) {
  fs.mkdirSync(path.join(config.root, ".slotcast"), { recursive: true });
  const unlock = lock(config);
  if (!unlock) return 0;
  try {
    const now = Date.now();
    const q = loadQueue(config);
    const save = () => saveQueue(config, q);
    for (const x of q) {
      if (x.status === "publishing" && x.publish_id) {
        await poll(config, x, save);
        continue;
      }
      if (x.status !== "scheduled") continue;
      if (onlyId ? x.id !== onlyId : new Date(x.at).getTime() > now) continue;
      if (!onlyId && now - new Date(x.at).getTime() > MISSED_AFTER_MS) {
        x.status = "missed";
        x.error = "время прошло больше 2 ч назад (компьютер спал?) — slotcast post-now или schedule заново";
        save();
        log(config, `! ${x.id}: пропущено`);
        continue;
      }
      try {
        if (!fs.existsSync(x.video) || sha256(x.video) !== x.sha256) throw new Error("видео изменилось или пропало после проверки — запусти check и schedule заново");
        const token = await accessToken(config, x.account);
        const ci = await creatorInfo(token); // обязательный запрос перед каждой публикацией
        if (!ci.privacy_level_options.includes(x.opts.privacy)) throw new Error(`аккаунт больше не разрешает ${x.opts.privacy}`);
        x.status = "publishing";
        x.started = new Date().toISOString();
        save();
        log(config, `↑ ${x.id} → ${ci.creator_username}`);
        x.publish_id = await publishFile(token, { file: x.video, caption: x.caption, opts: x.opts, coverAt: x.coverAt });
        save();
        await poll(config, x, save);
      } catch (e) {
        x.status = "failed";
        x.error = e.message;
        save();
        log(config, `✗ ${x.id}: ${e.message}`);
      }
    }
  } finally {
    unlock();
  }
  return 0;
}

async function poll(config, x, save) {
  const token = await accessToken(config, x.account);
  for (let i = 0; i < 24; i++) {
    const s = await publishStatus(token, x.publish_id);
    if (s.status === "PUBLISH_COMPLETE") {
      x.status = "published";
      x.published = new Date().toISOString();
      const pid = s.publicaly_available_post_id?.[0];
      if (pid) x.url = `https://www.tiktok.com/video/${pid}`;
      save();
      const h = loadHistory(config);
      h.push({ id: x.id, account: x.account, sha256: x.sha256, at: x.published, url: x.url ?? null });
      saveHistory(config, h);
      log(config, `✓ ${x.id} опубликовано${x.url ? ` ${x.url}` : ""}`);
      return;
    }
    if (s.status === "FAILED") {
      x.status = "failed";
      x.error = `TikTok: ${s.fail_reason}`;
      save();
      log(config, `✗ ${x.id}: ${x.error}`);
      return;
    }
    await new Promise((r) => setTimeout(r, 5000));
  }
  log(config, `… ${x.id}: TikTok ещё обрабатывает, проверю в следующий проход`);
}

// launchd (macOS): `slotcast run` раз в минуту в папке проекта.
export function agent(config, sub) {
  if (process.platform !== "darwin") {
    console.error("Пока агент ставится только на macOS. На Linux/Windows — запускай `slotcast run` раз в минуту через cron / Планировщик.");
    return 2;
  }
  const label = `app.slotcast.${crypto.createHash("sha1").update(config.root).digest("hex").slice(0, 10)}`;
  const plist = path.join(os.homedir(), "Library", "LaunchAgents", `${label}.plist`);
  const bin = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..", "bin", "slotcast.js");
  const logFile = path.join(config.root, ".slotcast", "agent.out.log");
  const uid = process.getuid();
  if (sub === "install") {
    fs.mkdirSync(path.dirname(plist), { recursive: true });
    fs.mkdirSync(path.join(config.root, ".slotcast"), { recursive: true });
    const x = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
    fs.writeFileSync(plist, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array><string>${x(process.execPath)}</string><string>${x(bin)}</string><string>run</string></array>
<key>WorkingDirectory</key><string>${x(config.root)}</string>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin</string></dict>
<key>StartInterval</key><integer>60</integer>
<key>RunAtLoad</key><true/>
<key>StandardOutPath</key><string>${x(logFile)}</string>
<key>StandardErrorPath</key><string>${x(logFile)}</string>
</dict></plist>
`);
    try {
      execFileSync("launchctl", ["bootout", `gui/${uid}/${label}`], { stdio: "ignore" });
    } catch {}
    execFileSync("launchctl", ["bootstrap", `gui/${uid}`, plist]);
    console.log(`✓ агент установлен (${label}), проверяет очередь раз в минуту. Лог: ${path.relative(process.cwd(), path.join(config.root, ".slotcast", "agent.log"))}`);
    return 0;
  }
  if (sub === "uninstall") {
    try {
      execFileSync("launchctl", ["bootout", `gui/${uid}/${label}`], { stdio: "ignore" });
    } catch {}
    fs.rmSync(plist, { force: true });
    console.log("✓ агент удалён");
    return 0;
  }
  let running = false;
  try {
    execFileSync("launchctl", ["print", `gui/${uid}/${label}`], { stdio: "ignore" });
    running = true;
  } catch {}
  console.log(running ? `✓ агент работает (${label})` : "✗ агент не установлен: slotcast agent install");
  const lf = path.join(config.root, ".slotcast", "agent.log");
  if (fs.existsSync(lf)) console.log(fs.readFileSync(lf, "utf8").trim().split("\n").slice(-5).join("\n"));
  return running ? 0 : 1;
}
