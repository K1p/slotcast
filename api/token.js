// Ключ подключения → свежий access token (+ обновлённый ключ, если TikTok сменил refresh token).
import { seal, unseal } from "../lib/seal.js";
import { tokenRequest } from "../lib/tiktok.js";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  let k;
  try {
    k = unseal(req.body?.key);
  } catch {
    return res.status(401).json({ error: "invalid key" });
  }
  try {
    const tok = await tokenRequest({ grant_type: "refresh_token", refresh_token: k.r });
    const key = tok.refresh_token && tok.refresh_token !== k.r ? seal({ ...k, r: tok.refresh_token }) : req.body.key;
    return res.json({ access_token: tok.access_token, expires_in: tok.expires_in, open_id: tok.open_id, name: k.n, key });
  } catch (e) {
    return res.status(502).json({ error: e.message });
  }
}
