// Проверка публикаций до постановки в очередь. Ничего не отправляет.
import fs from "node:fs";
import path from "node:path";
import { PRIVACY } from "./config.js";
import { readPost } from "./posts.js";
import { formatLocal, parseLocal, slotCandidates } from "./time.js";
import { hasFfprobe, probe, sha256 } from "./video.js";

export const LIMITS = {
  captionMax: 2200, // UTF-16 code units, TikTok Direct Post `title`
  sizeMax: 4 * 1024 ** 3,
  durationMax: 600, // пока нет creator_info аккаунта
  fpsMin: 23,
  fpsMax: 60,
  sideMin: 360,
  sideWarn: 720,
  firstLineWarn: 100,
  hashtagsWarn: 5,
  leadMinutes: 10,
};

const VIDEO_EXT = new Set([".mp4", ".mov", ".webm"]);
const VCODECS = new Set(["h264", "hevc", "vp8", "vp9"]);
const BOOL = ["comments", "duet", "stitch", "ai_generated", "branded", "brand_organic"];

function loadHistory(config) {
  const p = path.join(config.root, ".slotcast", "history.json");
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return [];
  }
}

/**
 * @param {object} config        из loadConfig
 * @param {string[]} files       пути posts/*.md
 * @param {object} ctx           { now: Date, queue: [{account, at: Date, id}], creators: {alias: creator_info} }
 */
export function checkPosts(config, files, ctx = {}) {
  const now = ctx.now ?? new Date();
  const queue = (ctx.queue ?? []).map((q) => ({ ...q, at: new Date(q.at) }));
  const creators = ctx.creators ?? null;
  const history = loadHistory(config);
  const ffprobe = hasFfprobe();
  const results = [];
  const taken = [...queue]; // занятые времена: очередь + уже проверенные посты
  const gapMs = config.minGapHours * 3600e3;
  const lead = config.leadMinutes ?? LIMITS.leadMinutes;
  const earliest = new Date(now.getTime() + lead * 60e3);
  const seenHashes = new Map();

  for (const file of files) {
    const post = readPost(file, config);
    const errors = [...post.errors];
    const warnings = [];
    const r = { id: post.id, file, account: post.account, handle: null, at: null, atLocal: null,
      video: post.video, opts: post.opts, caption: post.caption, coverAt: post.coverAt ?? null, errors, warnings, probe: null };

    // аккаунт
    if (!post.account) errors.push("missing field: account");
    else if (!(post.account in config.accounts)) {
      errors.push(`account "${post.account}" is not in [accounts] (have: ${Object.keys(config.accounts).join(", ") || "none"})`);
    } else r.handle = config.accounts[post.account];

    // настройки
    if (!PRIVACY.includes(post.opts.privacy)) errors.push(`privacy "${post.opts.privacy}": allowed ${PRIVACY.join(", ")}`);
    for (const k of BOOL) if (typeof post.opts[k] !== "boolean") errors.push(`${k} must be true or false`);
    if (post.opts.branded && post.opts.privacy === "SELF_ONLY") errors.push("branded content cannot be posted with privacy SELF_ONLY");
    const ci = creators && post.account ? creators[post.account] : null;
    if (creators && post.account && !ci) errors.push(`account "${post.account}" is not connected: slotcast login ${post.account}`);
    if (ci) {
      if (!ci.privacy_level_options.includes(post.opts.privacy)) errors.push(`the account does not allow privacy ${post.opts.privacy} (available: ${ci.privacy_level_options.join(", ")})`);
      if (post.opts.comments && ci.comment_disabled) errors.push("comments are turned off in the account settings — set comments: false");
      if (post.opts.duet && ci.duet_disabled) errors.push("duets are turned off in the account settings — set duet: false");
      if (post.opts.stitch && ci.stitch_disabled) errors.push("stitches are turned off in the account settings — set stitch: false");
    }

    // подпись
    const cap = post.caption;
    if (!cap) errors.push("empty caption");
    if (cap.length > LIMITS.captionMax) errors.push(`caption is ${cap.length} characters, max ${LIMITS.captionMax}`);
    const first = cap.split("\n")[0] ?? "";
    if (first.length > LIMITS.firstLineWarn) warnings.push(`first line is ${first.length} characters — the feed shows ~${LIMITS.firstLineWarn}`);
    const tags = cap.match(/#[\p{L}\p{N}_]+/gu) ?? [];
    if (tags.length > LIMITS.hashtagsWarn) warnings.push(`${tags.length} hashtags — 3–5 is usually enough`);

    // видео
    if (!post.videoRaw) errors.push("missing field: video");
    else if (!fs.existsSync(post.video)) errors.push(`file not found: ${post.videoRaw}`);
    else {
      const ext = path.extname(post.video).toLowerCase();
      if (!VIDEO_EXT.has(ext)) errors.push(`format ${ext}: use mp4, mov or webm`);
      const size = fs.statSync(post.video).size;
      if (size > LIMITS.sizeMax) errors.push(`file is ${(size / 1024 ** 3).toFixed(1)} GB, max 4 GB`);
      if (!ffprobe) warnings.push("ffprobe not found — codec, duration and frame size not checked");
      else {
        let p;
        try {
          p = probe(post.video);
        } catch {
          errors.push("video cannot be read (ffprobe)");
        }
        if (p) {
          r.probe = p;
          const maxDur = ci?.max_video_post_duration_sec ?? LIMITS.durationMax;
          if (!p.vcodec) errors.push("no video stream in the file");
          else if (!VCODECS.has(p.vcodec)) errors.push(`video codec ${p.vcodec}: use H.264, H.265, VP8 or VP9`);
          if (!p.acodec) warnings.push("no audio");
          if (p.duration < 3) errors.push(`duration ${p.duration.toFixed(1)} s — min 3 s`);
          if (p.duration > maxDur) errors.push(`duration ${p.duration.toFixed(0)} s, the account allows ${maxDur} s`);
          if (p.fps < LIMITS.fpsMin - 0.5 || p.fps > LIMITS.fpsMax + 0.5) errors.push(`frame rate ${p.fps.toFixed(1)} fps — must be ${LIMITS.fpsMin}–${LIMITS.fpsMax}`);
          const short = Math.min(p.width, p.height);
          if (short < LIMITS.sideMin) errors.push(`frame ${p.width}×${p.height}: short side below ${LIMITS.sideMin} px`);
          else if (short < LIMITS.sideWarn) warnings.push(`frame ${p.width}×${p.height}: below 720p`);
          if (Math.abs(p.width / p.height - 9 / 16) > 0.02) warnings.push(`frame ${p.width}×${p.height}: not 9:16`);
          if (post.coverAt != null && (typeof post.coverAt !== "number" || post.coverAt < 0 || post.coverAt > p.duration)) {
            errors.push(`cover_at = ${post.coverAt}: must be a second from 0 to ${p.duration.toFixed(1)}`);
          }
        }
      }
      const hash = sha256(post.video);
      r.sha256 = hash;
      const twin = seenHashes.get(`${post.account}:${hash}`);
      if (twin) errors.push(`the same file is already in this check for "${post.account}" (${twin})`);
      seenHashes.set(`${post.account}:${hash}`, post.id);
      const old = history.find((h) => h.sha256 === hash && h.account === post.account);
      if (old) warnings.push(`this file was already posted to "${post.account}" on ${old.at} (${old.id})`);
    }

    // время
    const sameAcc = (t) => taken.filter((q) => q.account === post.account && Math.abs(q.at - t) < gapMs);
    if (post.atIsDate) errors.push("at: put the time in quotes: \"YYYY-MM-DD HH:MM\"");
    else if (post.at != null) {
      const t = parseLocal(post.at, config.timezone);
      if (!t) errors.push(`at "${post.at}": use "YYYY-MM-DD HH:MM" (${config.timezone})`);
      else {
        r.at = t;
        if (t < earliest) errors.push(`time ${post.at} is in the past or less than ${lead} min away`);
        const clash = sameAcc(t);
        if (clash.length) errors.push(`less than ${config.minGapHours} h from ${clash.map((c) => `${c.id} (${formatLocal(c.at, config.timezone)})`).join(", ")}`);
      }
    } else if (post.account && config.slots[post.account]) {
      r.at = slotCandidates(config.slots[post.account], config.timezone, earliest).find((t) => !sameAcc(t).length) ?? null;
      if (!r.at) errors.push("no free slot in the next 30 days");
      else r.autoSlot = true;
    } else if (post.account) errors.push(`no "at" and no slot for "${post.account}" in [slots]`);
    if (r.at) {
      r.atLocal = formatLocal(r.at, config.timezone);
      taken.push({ account: post.account, at: r.at, id: post.id }); // слот занят, даже если пост пока с ошибками
    }

    results.push(r);
  }
  return { results, online: !!creators, ok: results.every((r) => !r.errors.length) };
}
