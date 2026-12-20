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
    if (!post.account) errors.push("нет поля account");
    else if (!(post.account in config.accounts)) {
      errors.push(`аккаунт «${post.account}» не описан в [accounts] (есть: ${Object.keys(config.accounts).join(", ")})`);
    } else r.handle = config.accounts[post.account];

    // настройки
    if (!PRIVACY.includes(post.opts.privacy)) errors.push(`privacy «${post.opts.privacy}»: допустимо ${PRIVACY.join(", ")}`);
    for (const k of BOOL) if (typeof post.opts[k] !== "boolean") errors.push(`${k} должно быть true или false`);
    if (post.opts.branded && post.opts.privacy === "SELF_ONLY") errors.push("рекламный контент (branded) нельзя публиковать с видимостью SELF_ONLY");
    const ci = creators && post.account ? creators[post.account] : null;
    if (creators && post.account && !ci) errors.push(`аккаунт «${post.account}» не подключён на сервере`);
    if (ci) {
      if (!ci.privacy_level_options.includes(post.opts.privacy)) errors.push(`аккаунт не разрешает видимость ${post.opts.privacy} (доступно: ${ci.privacy_level_options.join(", ")})`);
      if (post.opts.comments && ci.comment_disabled) errors.push("комментарии отключены в настройках аккаунта — поставь comments: false");
      if (post.opts.duet && ci.duet_disabled) errors.push("дуэты отключены в настройках аккаунта — поставь duet: false");
      if (post.opts.stitch && ci.stitch_disabled) errors.push("стежки отключены в настройках аккаунта — поставь stitch: false");
    }

    // подпись
    const cap = post.caption;
    if (!cap) errors.push("пустая подпись");
    if (cap.length > LIMITS.captionMax) errors.push(`подпись ${cap.length} символов, максимум ${LIMITS.captionMax}`);
    const first = cap.split("\n")[0] ?? "";
    if (first.length > LIMITS.firstLineWarn) warnings.push(`первая строка ${first.length} символов — в ленте видно ~${LIMITS.firstLineWarn}`);
    const tags = cap.match(/#[\p{L}\p{N}_]+/gu) ?? [];
    if (tags.length > LIMITS.hashtagsWarn) warnings.push(`${tags.length} хэштегов — обычно хватает 3–5`);

    // видео
    if (!post.videoRaw) errors.push("нет поля video");
    else if (!fs.existsSync(post.video)) errors.push(`файл не найден: ${post.videoRaw}`);
    else {
      const ext = path.extname(post.video).toLowerCase();
      if (!VIDEO_EXT.has(ext)) errors.push(`формат ${ext}: нужен mp4, mov или webm`);
      const size = fs.statSync(post.video).size;
      if (size > LIMITS.sizeMax) errors.push(`файл ${(size / 1024 ** 3).toFixed(1)} ГБ, максимум 4 ГБ`);
      if (!ffprobe) warnings.push("ffprobe не найден — кодек, длительность и размер кадра не проверены");
      else {
        let p;
        try {
          p = probe(post.video);
        } catch {
          errors.push("видео не читается (ffprobe)");
        }
        if (p) {
          r.probe = p;
          const maxDur = ci?.max_video_post_duration_sec ?? LIMITS.durationMax;
          if (!p.vcodec) errors.push("в файле нет видеодорожки");
          else if (!VCODECS.has(p.vcodec)) errors.push(`видеокодек ${p.vcodec}: нужен H.264, H.265, VP8 или VP9`);
          if (!p.acodec) warnings.push("нет звука");
          if (p.duration < 3) errors.push(`длительность ${p.duration.toFixed(1)} с — минимум 3 с`);
          if (p.duration > maxDur) errors.push(`длительность ${p.duration.toFixed(0)} с, аккаунт допускает ${maxDur} с`);
          if (p.fps < LIMITS.fpsMin - 0.5 || p.fps > LIMITS.fpsMax + 0.5) errors.push(`частота ${p.fps.toFixed(1)} к/с — нужно ${LIMITS.fpsMin}–${LIMITS.fpsMax}`);
          const short = Math.min(p.width, p.height);
          if (short < LIMITS.sideMin) errors.push(`кадр ${p.width}×${p.height}: меньше ${LIMITS.sideMin} px по короткой стороне`);
          else if (short < LIMITS.sideWarn) warnings.push(`кадр ${p.width}×${p.height}: ниже 720p`);
          if (Math.abs(p.width / p.height - 9 / 16) > 0.02) warnings.push(`кадр ${p.width}×${p.height}: не 9:16`);
          if (post.coverAt != null && (typeof post.coverAt !== "number" || post.coverAt < 0 || post.coverAt > p.duration)) {
            errors.push(`cover_at = ${post.coverAt}: нужна секунда от 0 до ${p.duration.toFixed(1)}`);
          }
        }
      }
      const hash = sha256(post.video);
      r.sha256 = hash;
      const twin = seenHashes.get(`${post.account}:${hash}`);
      if (twin) errors.push(`тот же файл уже в этой проверке для «${post.account}» (${twin})`);
      seenHashes.set(`${post.account}:${hash}`, post.id);
      const old = history.find((h) => h.sha256 === hash && h.account === post.account);
      if (old) warnings.push(`этот файл уже публиковался в «${post.account}» ${old.at} (${old.id})`);
    }

    // время
    const sameAcc = (t) => taken.filter((q) => q.account === post.account && Math.abs(q.at - t) < gapMs);
    if (post.atIsDate) errors.push("at: возьми время в кавычки или пиши «ГГГГ-ММ-ДД ЧЧ:ММ»");
    else if (post.at != null) {
      const t = parseLocal(post.at, config.timezone);
      if (!t) errors.push(`at «${post.at}»: нужно «ГГГГ-ММ-ДД ЧЧ:ММ» (${config.timezone})`);
      else {
        r.at = t;
        if (t < earliest) errors.push(`время ${post.at} уже прошло или ближе ${lead} мин`);
        const clash = sameAcc(t);
        if (clash.length) errors.push(`ближе ${config.minGapHours} ч к ${clash.map((c) => `${c.id} (${formatLocal(c.at, config.timezone)})`).join(", ")}`);
      }
    } else if (post.account && config.slots[post.account]) {
      r.at = slotCandidates(config.slots[post.account], config.timezone, earliest).find((t) => !sameAcc(t).length) ?? null;
      if (!r.at) errors.push("нет свободного слота в ближайшие 30 дней");
      else r.autoSlot = true;
    } else if (post.account) errors.push(`нет at и нет слота для «${post.account}» в [slots]`);
    if (r.at) {
      r.atLocal = formatLocal(r.at, config.timezone);
      taken.push({ account: post.account, at: r.at, id: post.id }); // слот занят, даже если пост пока с ошибками
    }

    results.push(r);
  }
  return { results, online: !!creators, ok: results.every((r) => !r.errors.length) };
}
