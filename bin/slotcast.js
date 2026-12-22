#!/usr/bin/env node
// slotcast — публикация в TikTok по расписанию.
import path from "node:path";
import { checkPosts } from "../src/check.js";
import { findConfig, loadConfig } from "../src/config.js";
import { listPosts } from "../src/posts.js";
import { init, installSkill, login } from "../src/login.js";
import { accounts, agent, cancel, connect, onlineContext, queueContext, run, showQueue } from "../src/commands.js";
import { preview } from "../src/preview.js";

const HELP = `slotcast <command> [posts…] [--json]

  init [alias]             create slotcast.toml and posts/, connect an account
  login <alias>            connect a TikTok account in the browser
  connect <alias> <key>    connect with a key manually (browser on another machine)
  accounts                 connected accounts and their TikTok settings
  check [posts…]           validate posts (default: all posts/*.md)
  preview [posts…]         review, edit and schedule posts on a local page
                           (default: posts not queued yet; --no-open prints the link only)
  queue                    queue and statuses
  cancel <id>              remove from the queue
  post-now <id>            publish a scheduled post now
  run                      one agent pass (publishes posts that are due)
  agent install|status|uninstall   background agent (macOS)
  skill install            install the skill for Claude Code and Codex (~/.claude/skills, ~/.codex/skills)

A project is a folder with slotcast.toml (searched upward from the current one).`;

function short(s, n) {
  s = s.replace(/\s+/g, " ");
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

function flags(o) {
  const f = [o.privacy === "PUBLIC_TO_EVERYONE" ? "public" : o.privacy];
  f.push(`comments ${o.comments ? "on" : "off"}`, `duet ${o.duet ? "on" : "off"}`, `stitch ${o.stitch ? "on" : "off"}`);
  if (o.ai_generated) f.push("AI-generated");
  if (o.branded) f.push("branded");
  return f.join(", ");
}

function printReport(config, rep) {
  const tz = config.timezone;
  console.log(`Project: ${config.file}  (timezone ${tz})`);
  if (!rep.online) console.log("Offline check: no connected accounts, TikTok settings not checked (slotcast login <alias>).");
  console.log("");
  for (const r of rep.results) {
    const mark = r.errors.length ? "✗" : r.warnings.length ? "!" : "✓";
    const when = r.atLocal ? `${r.atLocal}${r.autoSlot ? " (slot)" : ""}` : "—";
    const acc = r.account ? `${r.account}${r.handle ? ` ${r.handle}` : ""}` : "—";
    console.log(`${mark} ${r.id}`);
    console.log(`    account  ${acc}`);
    console.log(`    time     ${when}`);
    if (r.probe) console.log(`    video    ${path.basename(r.video)} · ${r.probe.duration.toFixed(1)} s · ${r.probe.width}×${r.probe.height} · ${r.probe.fps.toFixed(0)} fps`);
    console.log(`    settings ${flags(r.opts)}`);
    console.log(`    caption  ${short(r.caption, 90)}`);
    for (const e of r.errors) console.log(`    ✗ ${e}`);
    for (const w of r.warnings) console.log(`    ! ${w}`);
  }
  const bad = rep.results.filter((r) => r.errors.length).length;
  const warn = rep.results.filter((r) => !r.errors.length && r.warnings.length).length;
  console.log("");
  console.log(bad ? `To fix: ${bad} of ${rep.results.length}.` : `Ready to schedule: ${rep.results.length}${warn ? ` (with warnings: ${warn})` : ""}.`);
}

async function main(argv) {
  const json = argv.includes("--json");
  const noOpen = argv.includes("--no-open");
  const args = argv.filter((a) => !["--json", "--yes", "--no-open"].includes(a));
  const cmd = args.shift();
  if (!cmd || cmd === "help" || cmd === "--help") {
    console.log(HELP);
    return 0;
  }
  if (cmd === "init") return init(process.cwd(), args[0]);
  if (cmd === "skill") return installSkill(args[0]);
  const cfgFile = findConfig();
  if (!cfgFile) {
    console.error("slotcast.toml not found here or above. Run: slotcast init");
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
      console.error(`No posts: ${path.relative(process.cwd(), config.postsDir) || "."}/*.md`);
      return 2;
    }
    const first = checkPosts(config, files);
    let creators = null;
    try {
      creators = await onlineContext(config, first.results.map((r) => r.account).filter(Boolean));
    } catch (e) {
      console.error(`! online check failed: ${e.message}`);
    }
    const rep = checkPosts(config, files, { queue: queueContext(config, first.results.map((r) => r.id)), creators: creators ?? undefined });
    if (json) console.log(JSON.stringify(rep, null, 2));
    else printReport(config, rep);
    return rep.ok ? 0 : 1;
  }
  switch (cmd) {
    case "login": return login(config, args[0]);
    case "connect": return connect(config, args[0], args[1]);
    case "accounts": return accounts(config);
    case "schedule": // прежнее имя команды: подтверждение теперь только на странице
    case "preview": return preview(config, args.map((a) => path.resolve(a)), { open: !noOpen });
    case "queue": return showQueue(config);
    case "cancel": return cancel(config, args[0]);
    case "post-now": return run(config, { onlyId: args[0] });
    case "run": return run(config);
    case "agent": return agent(config, args[0] ?? "status");
  }
  console.error(`Unknown command "${cmd}". See: slotcast help`);
  return 2;
}

main(process.argv.slice(2)).then((c) => (process.exitCode = c), (e) => {
  console.error(`✗ ${e.message}`);
  process.exitCode = 2;
});
