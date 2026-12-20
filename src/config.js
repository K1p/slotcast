// Загрузка slotcast.toml: ищем вверх от текущей папки.
import fs from "node:fs";
import path from "node:path";
import { parse } from "smol-toml";

export const CONFIG_NAME = "slotcast.toml";

export const PRIVACY = ["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR", "SELF_ONLY"];

const DEFAULTS = {
  privacy: "PUBLIC_TO_EVERYONE",
  comments: true,
  duet: false,
  stitch: false,
  ai_generated: false,
  branded: false,
  brand_organic: false,
};

export function findConfig(start = process.cwd()) {
  let dir = path.resolve(start);
  for (;;) {
    const p = path.join(dir, CONFIG_NAME);
    if (fs.existsSync(p)) return p;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

export function loadConfig(file) {
  const raw = parse(fs.readFileSync(file, "utf8"));
  const errors = [];
  const tz = raw.timezone ?? "UTC";
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
  } catch {
    errors.push(`timezone «${tz}» не распознан (нужно имя вроде Europe/Moscow)`);
  }
  const accounts = raw.accounts ?? {};
  if (!Object.keys(accounts).length) errors.push("в [accounts] нет ни одного аккаунта");
  const slots = raw.slots ?? {};
  for (const [a, t] of Object.entries(slots)) {
    for (const one of [].concat(t)) {
      if (!/^\d{1,2}:\d{2}$/.test(String(one))) errors.push(`[slots] ${a} = «${one}»: нужно время ЧЧ:ММ`);
    }
  }
  const defaults = { ...DEFAULTS, ...(raw.defaults ?? {}) };
  return {
    file,
    root: path.dirname(file),
    timezone: tz,
    accounts,
    slots,
    defaults,
    postsDir: path.resolve(path.dirname(file), raw.posts_dir ?? "posts"),
    minGapHours: raw.min_gap_hours ?? 20,
    leadMinutes: raw.lead_minutes ?? 10,
    errors,
  };
}
