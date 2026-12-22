import crypto from "node:crypto";
import { signState } from "../../lib/seal.js";
import { LOCAL_CB, REDIRECT, SCOPES } from "../../lib/tiktok.js";

// Ключ отдаём только локальному CLI (LOCAL_CB: http://127.0.0.1:<порт>/cb).

export default function handler(req, res) {
  const { cb, ln } = req.query;
  if (cb && (!LOCAL_CB.test(cb) || !/^[\w-]{16,64}$/.test(ln ?? ""))) return res.status(400).send("bad local callback");
  const nonce = crypto.randomBytes(12).toString("base64url");
  const state = signState({ n: nonce, t: Date.now(), ...(cb ? { cb, ln } : {}) });
  res.setHeader("Set-Cookie", `sc_state=${nonce}; Path=/api/auth; HttpOnly; Secure; SameSite=Lax; Max-Age=900`);
  const url = new URL("https://www.tiktok.com/v2/auth/authorize/");
  url.search = new URLSearchParams({
    client_key: process.env.TIKTOK_CLIENT_KEY, scope: SCOPES, response_type: "code",
    redirect_uri: REDIRECT, state,
    disable_auto_auth: "1", // всегда показывать экран разрешений: видно, какой аккаунт и какие права
  });
  res.redirect(302, url.toString());
}
