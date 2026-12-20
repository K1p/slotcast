#!/usr/bin/env node
// slotcast — публикация в TikTok по расписанию.
import path from "node:path";
import { checkPosts } from "../src/check.js";
import { findConfig, loadConfig } from "../src/config.js";
import { listPosts } from "../src/posts.js";
import { init, installSkill, login } from "../src/login.js";
import { accounts, agent, cancel, connect, onlineContext, queueContext, run, schedule, showQueue } from "../src/commands.js";

const HELP = `slotcast <команда> [посты…] [--json] [--yes]

  init [алиас]             создать slotcast.toml и posts/, подключить аккаунт
  login <алиас>            подключить TikTok-аккаунт через браузер
  connect <алиас> <ключ>   подключить по ключу вручную (если браузер на другой машине)
  accounts                 подключённые аккаунты и их ограничения в TikTok
  check [posts…]           проверить публикации (по умолчанию все posts/*.md)
  schedule [posts…]        проверить и поставить в очередь (подтверждение или --yes)
  queue                    очередь и статусы
  cancel <id>              снять с очереди
  post-now <id>            опубликовать запланированное сейчас
  run                      один проход агента (публикует то, чьё время подошло)
  agent install|status|uninstall   фоновый агент (macOS)
  skill install            установить скилл для Claude Code и Codex (~/.claude/skills, ~/.codex/skills)

Проект — папка с slotcast.toml (ищется вверх от текущей).`;

function short(s, n) {
  s = s.replace(/\s+/g, " ");
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

function flags(o) {
  const f = [o.privacy === "PUBLIC_TO_EVERYONE" ? "публично" : o.privacy];
  f.push(`комм. ${o.comments ? "да" : "нет"}`, `дуэт ${o.duet ? "да" : "нет"}`, `стежок ${o.stitch ? "да" : "нет"}`);
  if (o.ai_generated) f.push("ИИ-контент");
  if (o.branded) f.push("реклама");
  return f.join(", ");
}

function printReport(config, rep) {
  const tz = config.timezone;
  console.log(`Проект: ${config.file}  (пояс ${tz})`);
  if (!rep.online) console.log("Офлайн-проверка: аккаунты не подключены, ограничения TikTok не проверены (slotcast connect).");
  console.log("");
  for (const r of rep.results) {
    const mark = r.errors.length ? "✗" : r.warnings.length ? "!" : "✓";
    const when = r.atLocal ? `${r.atLocal}${r.autoSlot ? " (слот)" : ""}` : "—";
    const acc = r.account ? `${r.account}${r.handle ? ` ${r.handle}` : ""}` : "—";
    console.log(`${mark} ${r.id}`);
    console.log(`    аккаунт  ${acc}`);
    console.log(`    время    ${when}`);
    if (r.probe) console.log(`    видео    ${path.basename(r.video)} · ${r.probe.duration.toFixed(1)} с · ${r.probe.width}×${r.probe.height} · ${r.probe.fps.toFixed(0)} к/с`);
    console.log(`    флаги    ${flags(r.opts)}`);
    console.log(`    подпись  ${short(r.caption, 90)}`);
    for (const e of r.errors) console.log(`    ✗ ${e}`);
    for (const w of r.warnings) console.log(`    ! ${w}`);
  }
  const bad = rep.results.filter((r) => r.errors.length).length;
  const warn = rep.results.filter((r) => !r.errors.length && r.warnings.length).length;
  console.log("");
  console.log(bad ? `Исправить: ${bad} из ${rep.results.length}.` : `Готово к постановке в очередь: ${rep.results.length}${warn ? ` (с замечаниями: ${warn})` : ""}.`);
}

async function main(argv) {
  const json = argv.includes("--json");
  const yes = argv.includes("--yes");
  const args = argv.filter((a) => a !== "--json" && a !== "--yes");
  const cmd = args.shift();
  if (!cmd || cmd === "help" || cmd === "--help") {
    console.log(HELP);
    return 0;
  }
  if (cmd === "init") return init(process.cwd(), args[0]);
  if (cmd === "skill") return installSkill(args[0]);
  const cfgFile = findConfig();
  if (!cfgFile) {
    console.error("slotcast.toml не найден в этой папке и выше.");
    return 2;
  }
  const config = loadConfig(cfgFile);
  if (config.errors.length) {
    for (const e of config.errors) console.error(`slotcast.toml: ${e}`);
    return 2;
  }
  if (cmd === "check") {
    const files = args.length ? args.map((a) => path.resolve(a)) : listPosts(config.postsDir);
    if (!files.length) {
      console.error(`Нет постов: ${path.relative(process.cwd(), config.postsDir) || "."}/*.md`);
      return 2;
    }
    const first = checkPosts(config, files);
    let creators = null;
    try {
      creators = await onlineContext(config, first.results.map((r) => r.account).filter(Boolean));
    } catch (e) {
      console.error(`! онлайн-проверка не удалась: ${e.message}`);
    }
    const rep = checkPosts(config, files, { queue: queueContext(config, first.results.map((r) => r.id)), creators: creators ?? undefined });
    if (json) console.log(JSON.stringify(rep, null, 2));
    else printReport(config, rep);
    return rep.ok ? 0 : 1;
  }
  const files = () => (args.length ? args.map((a) => path.resolve(a)) : listPosts(config.postsDir));
  switch (cmd) {
    case "login": return login(config, args[0]);
    case "connect": return connect(config, args[0], args[1]);
    case "accounts": return accounts(config);
    case "schedule": return schedule(config, files(), { yes, printReport });
    case "queue": return showQueue(config);
    case "cancel": return cancel(config, args[0]);
    case "post-now": return run(config, { onlyId: args[0] });
    case "run": return run(config);
    case "agent": return agent(config, args[0] ?? "status");
  }
  console.error(`Неизвестная команда «${cmd}». slotcast help`);
  return 2;
}

main(process.argv.slice(2)).then((c) => (process.exitCode = c), (e) => {
  console.error(`✗ ${e.message}`);
  process.exitCode = 2;
});
