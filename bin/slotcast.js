#!/usr/bin/env node
// slotcast — публикация в TikTok по расписанию. Сейчас работает `check`; остальное — по мере сервера.
import path from "node:path";
import { checkPosts } from "../src/check.js";
import { findConfig, loadConfig } from "../src/config.js";
import { listPosts } from "../src/posts.js";

const HELP = `slotcast <команда> [посты…] [--json]

  check [posts…]     проверить публикации (по умолчанию все posts/*.md)
  schedule [posts…]  поставить в очередь (нужен сервер — скоро)
  queue              очередь (скоро)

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
  if (!rep.online) console.log("Офлайн-проверка: аккаунты TikTok и очередь на сервере не проверены (нужен slotcast login).");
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

function main(argv) {
  const json = argv.includes("--json");
  const args = argv.filter((a) => a !== "--json");
  const cmd = args.shift();
  if (!cmd || cmd === "help" || cmd === "--help") {
    console.log(HELP);
    return 0;
  }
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
    const rep = checkPosts(config, files);
    if (json) console.log(JSON.stringify(rep, null, 2));
    else printReport(config, rep);
    return rep.ok ? 0 : 1;
  }
  console.error(`Команда «${cmd}» появится вместе с сервером. Сейчас доступна: check.`);
  return 2;
}

process.exitCode = main(process.argv.slice(2));
