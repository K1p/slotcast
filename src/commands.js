// Команды очереди, публикации и агента.
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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
    console.error(`slotcast connect <alias> <key>\nSimpler: slotcast login <alias>`);
    return 2;
  }
  if (!(alias in config.accounts)) console.log(`! alias "${alias}" is not in [accounts] of slotcast.toml — add it`);
  const creds = loadCreds(config);
  creds[alias] = { key };
  saveCreds(config, creds);
  console.log(`✓ key saved for "${alias}". Check: slotcast accounts`);
  return 0;
}

export async function accounts(config) {
  const creds = loadCreds(config);
  let bad = 0;
  for (const alias of Object.keys(config.accounts)) {
    if (!creds[alias]) {
      console.log(`✗ ${alias}: not connected — slotcast login ${alias}`);
      bad++;
      continue;
    }
    try {
      const ci = await creatorInfo(await accessToken(config, alias));
      console.log(`✓ ${alias}: ${ci.creator_nickname} (@${ci.creator_username}) · privacy: ${ci.privacy_level_options.join(", ")} · up to ${ci.max_video_post_duration_sec} s`);
      if (ci.comment_disabled || ci.duet_disabled || ci.stitch_disabled) {
        console.log(`    turned off in account settings: ${[ci.comment_disabled && "comments", ci.duet_disabled && "duets", ci.stitch_disabled && "stitches"].filter(Boolean).join(", ")}`);
      }
    } catch (e) {
      console.log(`✗ ${alias}: ${e.message}`);
      bad++;
    }
  }
  return bad ? 1 : 0;
}

// creator_info для аккаунтов, если есть ключи; иначе null (офлайн-проверка).
// soft: ошибка одного аккаунта не мешает остальным (страница preview покажет её у поста).
export async function onlineContext(config, aliases, { soft = false } = {}) {
  const creds = loadCreds(config);
  const need = [...new Set(aliases)].filter((a) => creds[a]);
  if (!need.length) return null;
  const creators = {};
  for (const a of need) {
    try {
      creators[a] = await creatorInfo(await accessToken(config, a));
    } catch (e) {
      // TikTok просит в таком случае остановить публикацию и предложить попробовать позже
      if (/^spam_risk|^reached_active_user_cap/.test(e.code ?? "")) creators[a] = { unavailable: `TikTok does not accept posts from this account right now, try again later (${e.code})` };
      else if (soft) creators[a] = { unavailable: e.message };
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

// Поставить проверенные посты в очередь (вызывается только после подтверждения на странице preview).
export function enqueue(config, results) {
  const ids = results.map((r) => r.id);
  const q = loadQueue(config).filter((x) => !ids.includes(x.id) || !["scheduled", "failed", "missed", "cancelled"].includes(x.status));
  for (const r of results) {
    q.push({
      id: r.id, account: r.account, at: r.at.toISOString(), video: r.video, sha256: r.sha256,
      caption: r.caption, opts: r.opts, coverAt: r.coverAt ?? null, status: "scheduled", added: new Date().toISOString(),
    });
  }
  saveQueue(config, q);
}

export function showQueue(config) {
  const q = loadQueue(config).sort((a, b) => a.at.localeCompare(b.at));
  if (!q.length) {
    console.log("The queue is empty.");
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
    console.error(`"${id}" is not scheduled.`);
    return 1;
  }
  x.status = "cancelled";
  saveQueue(config, q);
  console.log(`✓ cancelled: ${id}`);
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
        x.error = "more than 2 h late (was the computer asleep?) — slotcast post-now or schedule again";
        save();
        log(config, `! ${x.id}: missed`);
        continue;
      }
      try {
        if (!fs.existsSync(x.video) || sha256(x.video) !== x.sha256) throw new Error("the video changed or disappeared after the check — run check and schedule again");
        const token = await accessToken(config, x.account);
        const ci = await creatorInfo(token); // обязательный запрос перед каждой публикацией
        if (!ci.privacy_level_options.includes(x.opts.privacy)) throw new Error(`the account no longer allows ${x.opts.privacy}`);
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
      log(config, `✓ ${x.id} published${x.url ? ` ${x.url}` : ""}`);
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
  log(config, `… ${x.id}: TikTok is still processing, will check on the next pass`);
}

const agentLabel = (config) => `app.slotcast.${crypto.createHash("sha1").update(config.root).digest("hex").slice(0, 10)}`;

export function agentRunning(config) {
  try {
    execFileSync("launchctl", ["print", `gui/${process.getuid()}/${agentLabel(config)}`], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

// launchd (macOS): `slotcast run` раз в минуту в папке проекта.
export function agent(config, sub) {
  if (process.platform !== "darwin") {
    console.error("The agent installer supports macOS for now. On Linux/Windows run `slotcast run` every minute with cron / Task Scheduler.");
    return 2;
  }
  const label = agentLabel(config);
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
    console.log(`✓ agent installed (${label}), checks the queue every minute. Log: ${path.relative(process.cwd(), path.join(config.root, ".slotcast", "agent.log"))}`);
    return 0;
  }
  if (sub === "uninstall") {
    try {
      execFileSync("launchctl", ["bootout", `gui/${uid}/${label}`], { stdio: "ignore" });
    } catch {}
    fs.rmSync(plist, { force: true });
    console.log("✓ agent removed");
    return 0;
  }
  const running = agentRunning(config);
  console.log(running ? `✓ agent is running (${label})` : "✗ agent is not installed: slotcast agent install");
  const lf = path.join(config.root, ".slotcast", "agent.log");
  if (fs.existsSync(lf)) console.log(fs.readFileSync(lf, "utf8").trim().split("\n").slice(-5).join("\n"));
  return running ? 0 : 1;
}
