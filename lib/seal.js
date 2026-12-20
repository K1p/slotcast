// Шифрование «ключа подключения» (AES-256-GCM). Секрет — SLOTCAST_SECRET (32 байта в base64), только на сервере.
import crypto from "node:crypto";

function key() {
  const k = Buffer.from(process.env.SLOTCAST_SECRET ?? "", "base64");
  if (k.length !== 32) throw new Error("SLOTCAST_SECRET: нужно 32 байта в base64");
  return k;
}

export function seal(obj) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const body = Buffer.concat([c.update(JSON.stringify(obj), "utf8"), c.final()]);
  return "sc1_" + Buffer.concat([iv, c.getAuthTag(), body]).toString("base64url");
}

export function unseal(token) {
  if (typeof token !== "string" || !token.startsWith("sc1_")) throw new Error("bad key");
  const raw = Buffer.from(token.slice(4), "base64url");
  const d = crypto.createDecipheriv("aes-256-gcm", key(), raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8"));
}

// Подпись state для OAuth (CSRF), без хранения.
export function signState(data) {
  const body = Buffer.from(JSON.stringify(data)).toString("base64url");
  const mac = crypto.createHmac("sha256", key()).update(body).digest("base64url");
  return `${body}.${mac}`;
}

export function verifyState(s, maxAgeMs = 15 * 60e3) {
  const [body, mac] = String(s ?? "").split(".");
  if (!body || !mac) return null;
  const want = crypto.createHmac("sha256", key()).update(body).digest("base64url");
  if (mac.length !== want.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(want))) return null;
  const data = JSON.parse(Buffer.from(body, "base64url").toString());
  return Date.now() - data.t > maxAgeMs ? null : data;
}
