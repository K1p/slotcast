// posts/<id>.md: YAML front matter + подпись.
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";

const KNOWN = new Set([
  "account", "video", "at", "cover_at", "privacy", "comments", "duet", "stitch",
  "ai_generated", "branded", "brand_organic",
]);

export function listPosts(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith(".md")).sort(new Intl.Collator("en", { numeric: true }).compare).map((f) => path.join(dir, f));
}

export function readPost(file, config) {
  const text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  const id = path.basename(file, ".md");
  const errors = [];
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) {
    return { id, file, errors: ["no --- … --- front matter at the top of the file"], meta: {}, caption: text.trim() };
  }
  let meta = {};
  try {
    meta = YAML.parse(m[1]) ?? {};
  } catch (e) {
    errors.push(`front matter is not valid YAML: ${e.message.split("\n")[0]}`);
  }
  for (const k of Object.keys(meta)) if (!KNOWN.has(k)) errors.push(`unknown field "${k}"`);
  const opts = { ...config.defaults };
  for (const k of Object.keys(config.defaults)) if (k in meta) opts[k] = meta[k];
  return {
    id,
    file,
    account: meta.account,
    video: meta.video ? path.resolve(path.dirname(file), String(meta.video)) : null,
    videoRaw: meta.video,
    at: meta.at instanceof Date ? null : meta.at, // YAML мог разобрать дату сам — просим строку
    atIsDate: meta.at instanceof Date,
    coverAt: meta.cover_at,
    opts,
    caption: m[2].trim(),
    errors,
  };
}

// Записать значения со страницы preview в файл поста. Остальные поля и комментарии в YAML не трогаем.
export function savePost(file, v) {
  const text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  const doc = m ? YAML.parseDocument(m[1]) : null;
  if (!doc || doc.errors.length) throw new Error(`${path.basename(file)}: fix the front matter in the file first`);
  const quoted = (s) => {
    const n = doc.createNode(s);
    n.type = "QUOTE_DOUBLE"; // без кавычек YAML разберёт время как дату
    return n;
  };
  const put = (k, val) => {
    if (doc.get(k) !== val) doc.set(k, k === "at" ? quoted(val) : val);
  };
  if (v.at) put("at", v.at.replace("T", " "));
  if (v.coverAt != null) put("cover_at", v.coverAt);
  else doc.delete("cover_at");
  if (v.privacy) put("privacy", v.privacy);
  for (const k of ["comments", "duet", "stitch"]) put(k, !!v[k]);
  if (v.ai_generated || doc.has("ai_generated")) put("ai_generated", !!v.ai_generated);
  for (const k of ["branded", "brand_organic"]) {
    const on = !!v.disclose && !!v[k];
    if (on || doc.has(k)) put(k, on);
  }
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `---\n${doc.toString({ lineWidth: 0 }).trimEnd()}\n---\n${String(v.caption ?? "").trim()}\n`);
  fs.renameSync(tmp, file);
}
